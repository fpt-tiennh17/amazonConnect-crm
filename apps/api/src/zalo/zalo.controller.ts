import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Logger,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import { Permission } from '@crm/shared';
import type { Request, Response } from 'express';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { Audit, Public, RequirePermissions, SkipAudit } from '../auth/decorators';
import { ZodPipe } from '../common/zod-body.pipe';
import { TenantDb } from '../db/tenant-db.service';
import { ZaloAccountsService, type ZaloAccountRow } from './zalo-accounts.service';
import { verifyZaloSignature } from './zalo-api';
import { parseZaloEvent } from './zalo-events';
import { ZaloInboxService } from './zalo-inbox.service';
import {
  zaloAccountInput,
  zaloLinkInput,
  zaloListQuery,
  zaloReplyInput,
  zaloSimulateInput,
  type ZaloAccountParsed,
} from './zalo.schema';

/** Channel configuration (tenant admin). */
@Controller('channels/zalo')
export class ZaloAccountsController {
  constructor(private readonly accounts: ZaloAccountsService) {}

  @Get()
  @RequirePermissions(Permission.ChannelManage)
  list() {
    return this.accounts.list();
  }

  /** Whether the simulator (fake OA) can be used on this server. */
  @Get('capabilities')
  @RequirePermissions(Permission.ChannelSend)
  capabilities() {
    return { simulator: this.accounts.simulatorEnabled };
  }

  @Post()
  @RequirePermissions(Permission.ChannelManage)
  @Audit('channel.zalo.create', 'zalo_account')
  create(@Body(new ZodPipe(zaloAccountInput)) body: ZaloAccountParsed) {
    return this.accounts.create(body);
  }

  @Put(':id')
  @RequirePermissions(Permission.ChannelManage)
  @Audit('channel.zalo.update', 'zalo_account')
  update(@Param('id', new ParseUUIDPipe()) id: string, @Body(new ZodPipe(zaloAccountInput)) body: ZaloAccountParsed) {
    return this.accounts.update(id, body);
  }

  @Post(':id/enabled')
  @RequirePermissions(Permission.ChannelManage)
  @Audit('channel.zalo.enable', 'zalo_account')
  setEnabled(@Param('id', new ParseUUIDPipe()) id: string, @Body(new ZodPipe(z.object({ enabled: z.boolean() }))) b: { enabled: boolean }) {
    return this.accounts.setEnabled(id, b.enabled);
  }

  @Delete(':id')
  @RequirePermissions(Permission.ChannelManage)
  @Audit('channel.zalo.delete', 'zalo_account')
  remove(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.accounts.remove(id);
  }

  @Post(':id/oauth')
  @RequirePermissions(Permission.ChannelManage)
  @Audit('channel.zalo.oauth_start', 'zalo_account')
  oauth(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.accounts.oauthUrl(id);
  }
}

/** Zalo redirects the admin's browser here after granting permission (no CRM token). */
@Controller('zalo/oauth')
@Public()
export class ZaloOAuthController {
  constructor(private readonly accounts: ZaloAccountsService) {}

  @Get('callback')
  @SkipAudit()
  async callback(
    @Query('code') code: string | undefined,
    @Query('state') state: string | undefined,
    @Query('oa_id') oaId: string | undefined,
    @Res() res: Response,
  ) {
    const back = code && state ? await this.accounts.oauthCallback(state, code, oaId) : `${this.accounts.crmUrl}/admin/channels?zalo=denied`;
    res.redirect(302, back);
  }
}

/** Webhook from Zalo. Public; authenticated by the URL token and the event signature. */
@Controller('webhooks/zalo')
@Public()
export class ZaloWebhookController {
  private readonly logger = new Logger(ZaloWebhookController.name);

  constructor(
    private readonly tenantDb: TenantDb,
    private readonly accounts: ZaloAccountsService,
    private readonly inbox: ZaloInboxService,
  ) {}

  @Post(':token')
  @HttpCode(200)
  @SkipAudit()
  async receive(
    @Param('token') token: string,
    @Headers('x-zevent-signature') signature: string | undefined,
    @Req() req: Request & { rawBody?: Buffer },
  ) {
    const raw = req.rawBody?.toString('utf8') ?? JSON.stringify(req.body ?? {});
    const body = (req.body ?? {}) as { app_id?: string; timestamp?: string | number; event_name?: string };
    let newUser: { accountId: string; userId: string } | null = null;

    const handled = await this.tenantDb.runAsPlatform(async (tx) => {
      const res = await tx.execute(sql`select * from zalo_accounts where webhook_token = ${token}`);
      const acc = res.rows[0] as unknown as (ZaloAccountRow & { oa_secret_key_enc: string | null }) | undefined;
      if (!acc || acc.simulated || !acc.oa_secret_key_enc) return 'unknown';
      const ok =
        String(body.app_id ?? '') === acc.app_id &&
        verifyZaloSignature(signature, acc.app_id, raw, String(body.timestamp ?? ''), this.accounts.box.open(acc.oa_secret_key_enc));
      if (!ok) return 'bad-signature';
      if (acc.status === 'disabled') return 'disabled';

      const ev = parseZaloEvent(body);
      if (ev.kind !== 'ignore' && ev.oaId && ev.oaId !== acc.oa_id) return 'other-oa';
      switch (ev.kind) {
        case 'message': {
          const [known] = (
            await tx.execute(sql`select 1 from zalo_users where zalo_account_id = ${acc.id}::uuid and zalo_user_id = ${ev.userId}`)
          ).rows;
          await this.inbox.receive(tx, acc, {
            zaloUserId: ev.userId,
            text: ev.text,
            attachments: ev.attachments,
            externalId: ev.msgId,
            at: ev.at,
          });
          if (!known) newUser = { accountId: acc.id, userId: ev.userId };
          break;
        }
        case 'echo':
          await this.inbox.recordEcho(tx, acc, ev.userId, ev.text, ev.msgId, ev.at);
          break;
        case 'follow':
        case 'unfollow':
          await this.inbox.setFollow(tx, acc, ev.userId, ev.kind === 'follow');
          break;
        default:
          break;
      }
      return 'ok';
    });

    if (handled === 'bad-signature' || handled === 'unknown') {
      this.logger.warn(`Zalo webhook rejected (${handled}) for event ${body.event_name ?? '?'}`);
      throw new UnauthorizedException();
    }
    const nu = newUser as { accountId: string; userId: string } | null;
    if (nu) void this.fetchProfile(nu);
    return { ok: true };
  }

  /** Best effort: show the user's Zalo name instead of a number. */
  private async fetchProfile(u: { accountId: string; userId: string }) {
    try {
      const token = await this.accounts.accessToken(u.accountId);
      const p = await this.accounts.api.userProfile(token, u.userId);
      if (!p.displayName) return;
      await this.tenantDb.runAsPlatform((tx) =>
        tx.execute(sql`update zalo_users set display_name = ${p.displayName}
                        where zalo_account_id = ${u.accountId}::uuid and zalo_user_id = ${u.userId}`),
      );
    } catch (err) {
      this.logger.debug(`Zalo profile lookup failed: ${(err as Error).message}`);
    }
  }
}

/** Agent inbox. */
@Controller('inbox/zalo')
@RequirePermissions(Permission.ChannelSend)
export class ZaloInboxController {
  constructor(
    private readonly inbox: ZaloInboxService,
    private readonly accounts: ZaloAccountsService,
  ) {}

  /** OAs an agent can pick for the simulator (no secrets). */
  @Get('accounts')
  async accountList() {
    return (await this.accounts.list()).map((a) => ({ id: a.id, name: a.name, simulated: a.simulated, status: a.status }));
  }

  @Get()
  list(@Query(new ZodPipe(zaloListQuery)) q: z.infer<typeof zaloListQuery>) {
    return this.inbox.list(q.view, q.accountId);
  }

  @Get(':id')
  get(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.inbox.get(id);
  }

  @Post(':id/claim')
  @Audit('zalo.claim', 'interaction')
  claim(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.inbox.claim(id);
  }

  @Post(':id/reply')
  @Audit('zalo.reply', 'interaction')
  reply(@Param('id', new ParseUUIDPipe()) id: string, @Body(new ZodPipe(zaloReplyInput)) b: { text: string }) {
    return this.inbox.reply(id, b.text);
  }

  @Post(':id/end')
  @Audit('zalo.end', 'interaction')
  end(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.inbox.end(id);
  }

  @Put(':id/customer')
  @Audit('zalo.link_customer', 'interaction')
  link(@Param('id', new ParseUUIDPipe()) id: string, @Body(new ZodPipe(zaloLinkInput)) b: { customerId: string }) {
    return this.inbox.linkCustomer(id, b.customerId);
  }

  /** Simulator only (CRM_ENABLE_CCP_SIMULATOR + a simulated OA). */
  @Post('simulate')
  @Audit('zalo.simulate', 'interaction')
  simulate(@Body(new ZodPipe(zaloSimulateInput)) b: z.infer<typeof zaloSimulateInput>) {
    return this.inbox.simulate(b.accountId, b.text, b.zaloUserId, b.displayName);
  }
}
