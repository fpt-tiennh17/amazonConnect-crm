import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { normalizePhone, type CustomerDto, type CustomerSummary } from '@crm/shared';
import { and, asc, count, desc, eq, ilike, inArray, max, or, sql } from 'drizzle-orm';
import { requirePrincipal } from '../context/request-context';
import type { Tx } from '../db/db.tokens';
import { TenantDb } from '../db/tenant-db.service';
import { customerPhones, customers, interactions } from '../db/schema';
import type { CustomerInputParsed } from './customer.schema';

type CustomerRow = typeof customers.$inferSelect;

function toSummary(c: CustomerRow, primaryPhone: string | null): CustomerSummary {
  return {
    id: c.id,
    kind: c.kind as CustomerSummary['kind'],
    fullName: c.fullName,
    email: c.email,
    segment: c.segment,
    externalRef: c.externalRef,
    primaryPhone,
  };
}

function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (m) => `\\${m}`);
}

function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } };
  return e?.code === '23505' || e?.cause?.code === '23505';
}

@Injectable()
export class CustomersService {
  constructor(private readonly tenantDb: TenantDb) {}

  /** Phone-looking queries match phone numbers exactly; anything else matches name, email or reference. */
  async search(q: string | undefined, limit: number): Promise<CustomerSummary[]> {
    const country = requirePrincipal().tenant.defaultCountry;
    return this.tenantDb.run(async (tx) => {
      const term = q?.trim();
      const digits = term?.replace(/\D/g, '') ?? '';
      const phone = digits.length >= 6 ? normalizePhone(term, country) : null;

      let ids: string[] | null = null;
      if (phone) {
        ids = (
          await tx
            .selectDistinct({ id: customerPhones.customerId })
            .from(customerPhones)
            .where(eq(customerPhones.phoneE164, phone))
            .limit(limit)
        ).map((r) => r.id);
        if (!ids.length) return [];
      }

      const pattern = term ? `%${escapeLike(term)}%` : null;
      const rows = await tx
        .select()
        .from(customers)
        .where(
          ids
            ? inArray(customers.id, ids)
            : pattern
              ? or(
                  ilike(customers.fullName, pattern),
                  ilike(customers.email, pattern),
                  ilike(customers.externalRef, pattern),
                )
              : undefined,
        )
        .orderBy(ids || pattern ? asc(customers.fullName) : desc(customers.updatedAt))
        .limit(limit);
      return this.withPrimaryPhones(tx, rows);
    });
  }

  async lookupByPhone(phoneE164: string): Promise<CustomerSummary[]> {
    return this.tenantDb.run((tx) => this.lookupByPhoneTx(tx, phoneE164));
  }

  async lookupByPhoneTx(tx: Tx, phoneE164: string): Promise<CustomerSummary[]> {
    const rows = await tx
      .selectDistinct({ customer: customers })
      .from(customerPhones)
      .innerJoin(customers, eq(customers.id, customerPhones.customerId))
      .where(eq(customerPhones.phoneE164, phoneE164))
      .limit(20);
    return this.withPrimaryPhones(
      tx,
      rows.map((r) => r.customer),
    );
  }

  async get(id: string): Promise<CustomerDto> {
    return this.tenantDb.run(async (tx) => {
      const [c] = await tx.select().from(customers).where(eq(customers.id, id)).limit(1);
      if (!c) throw new NotFoundException('Không tìm thấy khách hàng');
      const phones = await tx
        .select()
        .from(customerPhones)
        .where(eq(customerPhones.customerId, id))
        .orderBy(desc(customerPhones.isPrimary), asc(customerPhones.createdAt));
      const [stats] = await tx
        .select({ n: count(), last: max(interactions.startedAt) })
        .from(interactions)
        .where(eq(interactions.customerId, id));
      const primary = phones[0]?.phoneE164 ?? null;
      return {
        ...toSummary(c, primary),
        notes: c.notes,
        attributes: c.attributes,
        phones: phones.map((p) => ({ phone: p.phoneE164, label: p.label, isPrimary: p.isPrimary })),
        stats: { interactions: Number(stats?.n ?? 0), lastInteractionAt: stats?.last?.toISOString() ?? null },
        createdAt: c.createdAt.toISOString(),
        updatedAt: c.updatedAt.toISOString(),
      };
    });
  }

  async create(input: CustomerInputParsed): Promise<CustomerDto> {
    const principal = requirePrincipal();
    const phones = this.normalizePhones(input.phones, principal.tenant.defaultCountry);
    const id = await this.write(async (tx) => {
      const [row] = await tx
        .insert(customers)
        .values({
          tenantId: principal.tenant.id,
          kind: input.kind,
          fullName: input.fullName,
          email: input.email,
          segment: input.segment,
          externalRef: input.externalRef,
          notes: input.notes,
          createdBy: principal.userId,
        })
        .returning({ id: customers.id });
      await this.replacePhones(tx, row.id, principal.tenant.id, phones);
      return row.id;
    });
    return this.get(id);
  }

  async update(id: string, input: CustomerInputParsed): Promise<CustomerDto> {
    const principal = requirePrincipal();
    const phones = this.normalizePhones(input.phones, principal.tenant.defaultCountry);
    await this.write(async (tx) => {
      const [row] = await tx
        .update(customers)
        .set({
          kind: input.kind,
          fullName: input.fullName,
          email: input.email,
          segment: input.segment,
          externalRef: input.externalRef,
          notes: input.notes,
          updatedAt: new Date(),
        })
        .where(eq(customers.id, id))
        .returning({ id: customers.id });
      if (!row) throw new NotFoundException('Không tìm thấy khách hàng');
      await this.replacePhones(tx, id, principal.tenant.id, phones);
    });
    return this.get(id);
  }

  /** Exact (case-insensitive) e-mail match, for e-mail and chat contacts. */
  async lookupByEmailTx(tx: Tx, email: string): Promise<CustomerSummary[]> {
    const rows = await tx
      .select()
      .from(customers)
      .where(sql`lower(${customers.email}) = lower(${email})`)
      .limit(20);
    return this.withPrimaryPhones(tx, rows);
  }

  async summaryTx(tx: Tx, id: string): Promise<CustomerSummary | null> {
    const rows = await tx.select().from(customers).where(eq(customers.id, id)).limit(1);
    const [summary] = await this.withPrimaryPhones(tx, rows);
    return summary ?? null;
  }

  async exists(tx: Tx, id: string): Promise<boolean> {
    const [row] = await tx.select({ id: customers.id }).from(customers).where(eq(customers.id, id)).limit(1);
    return !!row;
  }

  private async write<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    try {
      return await this.tenantDb.run(fn);
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictException('Mã khách hàng (external ref) đã tồn tại');
      throw err;
    }
  }

  private normalizePhones(phones: CustomerInputParsed['phones'], country: string) {
    const seen = new Set<string>();
    const out: { phoneE164: string; label: string | null }[] = [];
    for (const p of phones) {
      const e164 = normalizePhone(p.phone, country);
      if (!e164) throw new BadRequestException(`Số điện thoại không hợp lệ: ${p.phone}`);
      if (seen.has(e164)) continue;
      seen.add(e164);
      out.push({ phoneE164: e164, label: p.label });
    }
    return out;
  }

  private async replacePhones(
    tx: Tx,
    customerId: string,
    tenantId: string,
    phones: { phoneE164: string; label: string | null }[],
  ) {
    await tx.delete(customerPhones).where(eq(customerPhones.customerId, customerId));
    if (!phones.length) return;
    await tx.insert(customerPhones).values(
      phones.map((p, i) => ({ tenantId, customerId, phoneE164: p.phoneE164, label: p.label, isPrimary: i === 0 })),
    );
  }

  private async withPrimaryPhones(tx: Tx, rows: CustomerRow[]): Promise<CustomerSummary[]> {
    if (!rows.length) return [];
    const phones = await tx
      .select({ customerId: customerPhones.customerId, phone: customerPhones.phoneE164 })
      .from(customerPhones)
      .where(and(inArray(customerPhones.customerId, rows.map((r) => r.id)), eq(customerPhones.isPrimary, true)));
    const byCustomer = new Map(phones.map((p) => [p.customerId, p.phone]));
    return rows.map((r) => toSummary(r, byCustomer.get(r.id) ?? null));
  }
}
