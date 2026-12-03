import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { ConnectInstanceDto } from '@crm/shared';
import { asc, eq } from 'drizzle-orm';
import { requirePrincipal } from '../context/request-context';
import { TenantDb } from '../db/tenant-db.service';
import { connectInstances } from '../db/schema';
import type { ConnectInstanceInputParsed } from './connect-instance.schema';

type Row = typeof connectInstances.$inferSelect;

function toDto(r: Row): ConnectInstanceDto {
  return {
    id: r.id,
    name: r.name,
    region: r.region,
    instanceArn: r.instanceArn,
    ccpUrl: r.ccpUrl,
    ctrStreamArn: r.ctrStreamArn,
    agentEventStreamArn: r.agentEventStreamArn,
    recordingBucket: r.recordingBucket,
    ssoLoginUrl: r.ssoLoginUrl,
    taskFlowId: r.taskFlowId,
    smsOriginationIdentity: r.smsOriginationIdentity,
    smsConfigurationSet: r.smsConfigurationSet,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } };
  return e?.code === '23505' || e?.cause?.code === '23505';
}

/**
 * Per-tenant Amazon Connect instance settings. AWS credentials are never stored here:
 * the API and worker use an IAM role or environment credentials on the VPS.
 */
@Injectable()
export class ConnectInstancesService {
  constructor(private readonly tenantDb: TenantDb) {}

  async list(): Promise<ConnectInstanceDto[]> {
    const rows = await this.tenantDb.run((tx) =>
      tx.select().from(connectInstances).orderBy(asc(connectInstances.name)),
    );
    return rows.map(toDto);
  }

  async create(input: ConnectInstanceInputParsed): Promise<ConnectInstanceDto> {
    const tenantId = requirePrincipal().tenant.id;
    try {
      const [row] = await this.tenantDb.run((tx) =>
        tx
          .insert(connectInstances)
          .values({ ...input, tenantId })
          .returning(),
      );
      return toDto(row);
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictException('This instance ARN is already registered');
      throw err;
    }
  }

  async update(id: string, input: ConnectInstanceInputParsed): Promise<ConnectInstanceDto> {
    try {
      const [row] = await this.tenantDb.run((tx) =>
        tx
          .update(connectInstances)
          .set({ ...input, updatedAt: new Date() })
          .where(eq(connectInstances.id, id))
          .returning(),
      );
      if (!row) throw new NotFoundException();
      return toDto(row);
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictException('This instance ARN is already registered');
      throw err;
    }
  }

  async remove(id: string): Promise<{ id: string }> {
    const [row] = await this.tenantDb.run((tx) =>
      tx.delete(connectInstances).where(eq(connectInstances.id, id)).returning({ id: connectInstances.id }),
    );
    if (!row) throw new NotFoundException();
    return row;
  }
}
