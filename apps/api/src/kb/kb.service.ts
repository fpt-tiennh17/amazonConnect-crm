import { Injectable, NotFoundException } from '@nestjs/common';
import {
  foldVietnamese,
  hasPermission,
  Permission,
  searchTerms,
  type KbArticleDto,
  type KbArticleInput,
  type KbArticleSummary,
  type KbStatus,
} from '@crm/shared';
import { sql, type SQL } from 'drizzle-orm';
import { requirePrincipal } from '../context/request-context';
import type { Tx } from '../db/db.tokens';
import { TenantDb } from '../db/tenant-db.service';

type Row = Record<string, unknown>;
const iso = (v: unknown) => (v == null ? null : new Date(v as string).toISOString());

async function rows<T extends Row = Row>(tx: Tx, q: SQL): Promise<T[]> {
  return (await tx.execute(q)).rows as T[];
}

/** Title and tags count more than the body in the search text (they are repeated). */
export function buildSearchText(a: Pick<KbArticleInput, 'title' | 'body' | 'tags' | 'category'>): string {
  const head = [a.title, a.category ?? '', ...a.tags].join(' ');
  return foldVietnamese(`${head} ${head} ${head} ${a.body}`).replace(/\s+/g, ' ').slice(0, 200_000);
}

/** Plain-text passage around the first matching term (or the start of the body). */
export function excerpt(body: string, terms: string[], len = 220): string {
  const text = body.replace(/[#*_>`]/g, '').replace(/\s+/g, ' ').trim();
  if (!terms.length) return text.slice(0, len) + (text.length > len ? '…' : '');
  const folded = foldVietnamese(text);
  const at = Math.min(...terms.map((t) => folded.indexOf(t)).filter((i) => i >= 0), Number.MAX_SAFE_INTEGER);
  if (at === Number.MAX_SAFE_INTEGER) return text.slice(0, len) + (text.length > len ? '…' : '');
  const start = Math.max(0, at - 60);
  return (start > 0 ? '…' : '') + text.slice(start, start + len) + (start + len < text.length ? '…' : '');
}

const SELECT = sql`select a.*, coalesce(u.display_name, u.email) as updated_by_name
                     from kb_articles a left join users u on u.id = a.updated_by`;

function toSummary(r: Row, terms: string[] = []): KbArticleSummary {
  return {
    id: String(r.id),
    title: String(r.title),
    category: (r.category as string) ?? null,
    tags: (r.tags as string[]) ?? [],
    status: r.status as KbStatus,
    excerpt: excerpt(String(r.body ?? ''), terms),
    views: Number(r.views),
    helpful: Number(r.helpful),
    notHelpful: Number(r.not_helpful),
    updatedAt: iso(r.updated_at)!,
    updatedBy: (r.updated_by_name as string) ?? null,
  };
}

/**
 * Knowledge base: articles and scripts for agents, searched accent-insensitively
 * (Vietnamese folded to ASCII) with Postgres full-text ranking.
 */
@Injectable()
export class KbService {
  constructor(private readonly tenantDb: TenantDb) {}

  /**
   * Search (or list when q is empty). Agents only see published articles; editors also
   * see drafts and archived ones when asking for a status.
   */
  async search(q: string, opts: { status?: KbStatus; category?: string; limit: number }): Promise<KbArticleSummary[]> {
    const p = requirePrincipal();
    const editor = hasPermission(p.roles, Permission.KbManage);
    const terms = searchTerms(q);
    const where: SQL[] = [editor && opts.status ? sql`a.status = ${opts.status}` : editor && !opts.status && !q ? sql`a.status <> 'archived'` : sql`a.status = 'published'`];
    if (opts.category) where.push(sql`a.category = ${opts.category}`);
    // No terms: no ranking (a bare "order by 0" would be read as a column position).
    let rank: SQL | null = null;
    if (terms.length) {
      // Any term matches (prefix match), ranked by how well; short queries stay useful.
      const tsq = terms.map((t) => `${t}:*`).join(' | ');
      where.push(sql`a.search_tsv @@ to_tsquery('simple', ${tsq})`);
      rank = sql`ts_rank(a.search_tsv, to_tsquery('simple', ${tsq}))`;
    }
    return this.tenantDb.run(async (tx) =>
      (
        await rows(
          tx,
          sql`${SELECT} where ${sql.join(where, sql` and `)}
               order by ${rank ? sql`${rank} desc, ` : sql``}a.helpful - a.not_helpful desc, a.updated_at desc limit ${opts.limit}`,
        )
      ).map((r) => toSummary(r, terms)),
    );
  }

  async categories(): Promise<string[]> {
    return this.tenantDb.run(async (tx) =>
      (await rows(tx, sql`select distinct category from kb_articles where category is not null and status = 'published' order by 1`)).map(
        (r) => String(r.category),
      ),
    );
  }

  async get(id: string, countView: boolean): Promise<KbArticleDto> {
    const p = requirePrincipal();
    return this.tenantDb.run(async (tx) => {
      if (countView) await tx.execute(sql`update kb_articles set views = views + 1 where id = ${id}::uuid and status = 'published'`);
      const [r] = await rows(tx, sql`${SELECT} where a.id = ${id}::uuid`);
      if (!r || (r.status !== 'published' && !hasPermission(p.roles, Permission.KbManage))) {
        throw new NotFoundException('Không tìm thấy bài viết');
      }
      return { ...toSummary(r), body: String(r.body), createdAt: iso(r.created_at)!, publishedAt: iso(r.published_at) };
    });
  }

  async create(input: KbArticleInput): Promise<KbArticleDto> {
    const p = requirePrincipal();
    const id = await this.tenantDb.run(async (tx) => {
      const [r] = await rows(
        tx,
        sql`insert into kb_articles (tenant_id, title, body, category, tags, status, search_text, created_by, updated_by, published_at)
            values (${p.tenant.id}, ${input.title}, ${input.body}, ${input.category ?? null}, ${`{${input.tags.map((t) => `"${t.replace(/["\\]/g, '')}"`).join(',')}}`}::text[],
                    ${input.status}, ${buildSearchText(input)}, ${p.userId}, ${p.userId},
                    ${input.status === 'published' ? sql`now()` : sql`null`})
            returning id`,
      );
      return String(r.id);
    });
    return this.get(id, false);
  }

  async update(id: string, input: KbArticleInput): Promise<KbArticleDto> {
    const p = requirePrincipal();
    await this.tenantDb.run(async (tx) => {
      const r = await rows(
        tx,
        sql`update kb_articles set title = ${input.title}, body = ${input.body}, category = ${input.category ?? null},
                   tags = ${`{${input.tags.map((t) => `"${t.replace(/["\\]/g, '')}"`).join(',')}}`}::text[], status = ${input.status},
                   search_text = ${buildSearchText(input)}, updated_by = ${p.userId}, updated_at = now(),
                   published_at = case when ${input.status} = 'published' then coalesce(published_at, now()) else published_at end
             where id = ${id}::uuid returning id`,
      );
      if (!r.length) throw new NotFoundException('Không tìm thấy bài viết');
    });
    return this.get(id, false);
  }

  async remove(id: string): Promise<{ id: string }> {
    return this.tenantDb.run(async (tx) => {
      const r = await rows(tx, sql`delete from kb_articles where id = ${id}::uuid returning id`);
      if (!r.length) throw new NotFoundException('Không tìm thấy bài viết');
      return { id };
    });
  }

  async feedback(id: string, helpful: boolean): Promise<{ helpful: number; notHelpful: number }> {
    return this.tenantDb.run(async (tx) => {
      const [r] = await rows(
        tx,
        sql`update kb_articles set ${helpful ? sql`helpful = helpful + 1` : sql`not_helpful = not_helpful + 1`}
             where id = ${id}::uuid and status = 'published' returning helpful, not_helpful`,
      );
      if (!r) throw new NotFoundException('Không tìm thấy bài viết');
      return { helpful: Number(r.helpful), notHelpful: Number(r.not_helpful) };
    });
  }
}
