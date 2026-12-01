import {
  BadRequestException,
  Controller,
  Get,
  Headers,
  HttpCode,
  Logger,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Res,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { GetObjectCommand, S3Client, S3ServiceException } from '@aws-sdk/client-s3';
import { Permission, type RecordingTicket } from '@crm/shared';
import { eq } from 'drizzle-orm';
import type { Response } from 'express';
import { randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import { Audit, Public, RequirePermissions } from '../auth/decorators';
import { loadConfig } from '../config/config';
import { requirePrincipal } from '../context/request-context';
import type { Tx } from '../db/db.tokens';
import { TenantDb } from '../db/tenant-db.service';
import { connectInstances, interactions } from '../db/schema';
import { audioContentType, issueTicket, parseRecordingLocation, verifyTicket } from './ticket';

const TICKET_TTL_SEC = 30 * 60;
const RANGE_RE = /^bytes=\d*-\d*$/;

/**
 * Call recordings stay in the tenant's S3 bucket (Amazon Connect writes them there).
 * The API streams them after a permission check, so the bucket is never exposed and
 * every access is in the audit log.
 */
@Controller()
export class RecordingsController {
  private readonly logger = new Logger(RecordingsController.name);
  private readonly key: Buffer;
  private readonly clients = new Map<string, S3Client>();

  constructor(private readonly tenantDb: TenantDb) {
    const secret = loadConfig().CRM_RECORDING_TICKET_SECRET;
    if (!secret) {
      this.logger.warn('CRM_RECORDING_TICKET_SECRET is not set: using a per-process key (single API replica only)');
    }
    this.key = secret ? Buffer.from(secret, 'utf8') : randomBytes(32);
  }

  /** Grants playback of one recording; this is the audited access. */
  @Post('interactions/:id/recording-ticket')
  @HttpCode(200)
  @RequirePermissions(Permission.RecordingListen)
  @Audit('recording.access', 'interaction')
  async ticket(@Param('id', new ParseUUIDPipe()) id: string): Promise<RecordingTicket> {
    const p = requirePrincipal();
    const rec = await this.tenantDb.run((tx) => this.locate(tx, id));
    if (!rec) throw new NotFoundException('Cuộc gọi này không có ghi âm');
    const exp = Math.floor(Date.now() / 1000) + TICKET_TTL_SEC;
    const ticket = issueTicket({ t: p.tenant.id, i: id, u: p.userId, e: exp }, this.key);
    return { url: `/api/recordings/${ticket}`, expiresAt: new Date(exp * 1000).toISOString() };
  }

  /** Authenticated by the ticket in the path (an <audio> element cannot send headers). */
  @Get('recordings/:ticket')
  @Public()
  async stream(
    @Param('ticket') ticket: string,
    @Headers('range') range: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    const claims = verifyTicket(ticket, this.key);
    if (!claims) throw new UnauthorizedException('Liên kết nghe ghi âm không hợp lệ hoặc đã hết hạn');
    if (range && !RANGE_RE.test(range)) throw new BadRequestException('Range không hợp lệ');

    const rec = await this.tenantDb.runForTenant(claims.t, (tx) => this.locate(tx, claims.i));
    if (!rec) throw new NotFoundException();
    const region = rec.region ?? loadConfig().AWS_REGION;
    if (!region) throw new ServiceUnavailableException('Chưa cấu hình region cho ghi âm');

    try {
      const out = await this.s3(region).send(
        new GetObjectCommand({ Bucket: rec.bucket, Key: rec.key, Range: range }),
      );
      res.status(out.ContentRange ? 206 : 200);
      res.setHeader('content-type', audioContentType(rec.key, out.ContentType));
      res.setHeader('accept-ranges', 'bytes');
      res.setHeader('cache-control', 'private, no-store');
      if (out.ContentLength !== undefined) res.setHeader('content-length', String(out.ContentLength));
      if (out.ContentRange) res.setHeader('content-range', out.ContentRange);
      const body = out.Body as Readable | undefined;
      if (!body) {
        res.end();
        return;
      }
      body.on('error', (err) => {
        this.logger.warn(`Recording stream aborted: ${err.message}`);
        res.destroy(err);
      });
      res.on('close', () => body.destroy());
      body.pipe(res);
    } catch (err) {
      if (err instanceof S3ServiceException) {
        if (err.name === 'NoSuchKey') throw new NotFoundException('Không tìm thấy tệp ghi âm');
        if (err.name === 'InvalidRange') {
          res.status(416).end();
          return;
        }
        this.logger.error(`S3 ${err.name} for ${rec.bucket}: ${err.message}`);
        throw new ServiceUnavailableException('Không đọc được ghi âm từ S3');
      }
      throw err;
    }
  }

  /**
   * Resolves bucket, key and region. If the instance has a recording bucket configured,
   * the location must be inside it.
   */
  private async locate(tx: Tx, id: string) {
    const [row] = await tx
      .select({
        location: interactions.recordingLocation,
        region: connectInstances.region,
        bucket: connectInstances.recordingBucket,
      })
      .from(interactions)
      .leftJoin(connectInstances, eq(connectInstances.id, interactions.connectInstanceId))
      .where(eq(interactions.id, id))
      .limit(1);
    if (!row?.location) return null;
    const loc = parseRecordingLocation(row.location);
    if (!loc) return null;
    const allowed = row.bucket?.replace(/^s3:\/\//, '').split('/')[0];
    if (allowed && allowed !== loc.bucket) {
      this.logger.warn(`Recording of interaction ${id} is outside the configured bucket`);
      return null;
    }
    return { ...loc, region: row.region };
  }

  private s3(region: string): S3Client {
    let c = this.clients.get(region);
    if (!c) {
      const cfg = loadConfig();
      c = new S3Client({
        region,
        ...(cfg.CRM_S3_ENDPOINT ? { endpoint: cfg.CRM_S3_ENDPOINT } : {}),
        forcePathStyle: cfg.CRM_S3_FORCE_PATH_STYLE,
      });
      this.clients.set(region, c);
    }
    return c;
  }
}
