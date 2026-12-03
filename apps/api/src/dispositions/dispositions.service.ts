import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { DispositionDto } from '@crm/shared';
import { asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { requirePrincipal } from '../context/request-context';
import { TenantDb } from '../db/tenant-db.service';
import { dispositions } from '../db/schema';

export const dispositionInput = z.object({
  parentId: z.string().uuid().nullish().transform((v) => v ?? null),
  code: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9_]{2,40}$/, 'Mã gồm chữ in hoa, số, gạch dưới (2–40 ký tự)'),
  label: z.string().trim().min(1).max(120),
  requiresNote: z.boolean().default(false),
  active: z.boolean().default(true),
  sortOrder: z.number().int().min(0).max(10_000).default(0),
});
export type DispositionInputParsed = z.infer<typeof dispositionInput>;

type Row = typeof dispositions.$inferSelect;

export function toDispositionDto(r: Row): DispositionDto {
  return {
    id: r.id,
    parentId: r.parentId,
    code: r.code,
    label: r.label,
    requiresNote: r.requiresNote,
    active: r.active,
    sortOrder: r.sortOrder,
  };
}

function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } };
  return e?.code === '23505' || e?.cause?.code === '23505';
}

@Injectable()
export class DispositionsService {
  constructor(private readonly tenantDb: TenantDb) {}

  async list(includeInactive: boolean): Promise<DispositionDto[]> {
    const rows = await this.tenantDb.run((tx) =>
      tx
        .select()
        .from(dispositions)
        .where(includeInactive ? undefined : eq(dispositions.active, true))
        .orderBy(asc(dispositions.sortOrder), asc(dispositions.label)),
    );
    return rows.map(toDispositionDto);
  }

  async create(input: DispositionInputParsed): Promise<DispositionDto> {
    const tenantId = requirePrincipal().tenant.id;
    try {
      const [row] = await this.tenantDb.run((tx) =>
        tx
          .insert(dispositions)
          .values({ ...input, tenantId })
          .returning(),
      );
      return toDispositionDto(row);
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictException('Mã kết quả đã tồn tại');
      throw err;
    }
  }

  async update(id: string, input: DispositionInputParsed): Promise<DispositionDto> {
    try {
      const [row] = await this.tenantDb.run((tx) =>
        tx.update(dispositions).set(input).where(eq(dispositions.id, id)).returning(),
      );
      if (!row) throw new NotFoundException();
      return toDispositionDto(row);
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictException('Mã kết quả đã tồn tại');
      throw err;
    }
  }
}
