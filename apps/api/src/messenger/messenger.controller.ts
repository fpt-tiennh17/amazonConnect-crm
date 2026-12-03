import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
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
import { z } from 'zod';
import { Audit, Public, RequirePermissions, SkipAudit } from '../auth/decorators';
import { ZodPipe } from '../common/zod-body.pipe';
import { MessengerService } from './messenger.service';

const secret = z
  .string()
  .trim()
  .max(4000)
  .nullish()
  .transform((v) => v || null);

const pageInput = z.object({
  name: z.string().trim().min(1).max(200),
  pageId: z.string().trim().regex(/^\d{3,40}$/, 'Page ID là dãy số'),
  appId: z
    .string()
    .trim()
    .regex(/^\d{3,40}$/)
    .nullish()
    .transform((v) => v || null),
  appSecret: secret,
  pageToken: secret,
  simulated: z.boolean().optional(),
});

const listQuery = z.object({
  view: z.enum(['waiting', 'mine', 'open', 'recent']).default('open'),
  accountId: z.string().uuid().optional(),
});

@Controller('channels/messenger')
@RequirePermissions(Permission.ChannelManage)
export class MessengerPagesController {
  constructor(private readonly svc: MessengerService) {}

  @Get()
  list() {
    return this.svc.pages();
  }

  @Post()
  @Audit('channel.messenger.create', 'fb_page')
  create(@Body(new ZodPipe(pageInput)) b: z.infer<typeof pageInput>) {
    return this.svc.createPage(b);
  }

  @Put(':id')
  @Audit('channel.messenger.update', 'fb_page')
  update(@Param('id', new ParseUUIDPipe()) id: string, @Body(new ZodPipe(pageInput)) b: z.infer<typeof pageInput>) {
    return this.svc.updatePage(id, b);
  }

  @Post(':id/enabled')
  @Audit('channel.messenger.enable', 'fb_page')
  enabled(@Param('id', new ParseUUIDPipe()) id: string, @Body(new ZodPipe(z.object({ enabled: z.boolean() }))) b: { enabled: boolean }) {
    return this.svc.setEnabled(id, b.enabled);
  }

  @Delete(':id')
  @Audit('channel.messenger.delete', 'fb_page')
  remove(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.svc.removePage(id);
  }
}

/** Facebook webhook: GET verification and POST deliveries (signed with the app secret). */
@Controller('webhooks/messenger')
@Public()
export class MessengerWebhookController {
  private readonly logger = new Logger(MessengerWebhookController.name);

  constructor(private readonly svc: MessengerService) {}

  @Get(':token')
  @SkipAudit()
  async verify(
    @Param('token') token: string,
    @Query('hub.mode') mode: string | undefined,
    @Query('hub.verify_token') verifyToken: string | undefined,
    @Query('hub.challenge') challenge: string | undefined,
    @Res() res: Response,
  ) {
    if (!(await this.svc.verify(token, mode, verifyToken))) throw new ForbiddenException();
    res.type('text/plain').send(String(challenge ?? ''));
  }

  @Post(':token')
  @HttpCode(200)
  @SkipAudit()
  async receive(
    @Param('token') token: string,
    @Headers('x-hub-signature-256') signature: string | undefined,
    @Req() req: Request & { rawBody?: Buffer },
  ) {
    const raw = req.rawBody?.toString('utf8') ?? JSON.stringify(req.body ?? {});
    const r = await this.svc.receive(token, raw, signature, req.body);
    if (r !== 'ok') {
      this.logger.warn(`Messenger webhook rejected (${r})`);
      throw new UnauthorizedException();
    }
    return { ok: true };
  }
}

@Controller('inbox/messenger')
@RequirePermissions(Permission.ChannelSend)
export class MessengerInboxController {
  constructor(private readonly svc: MessengerService) {}

  /** Pages agents can pick for the simulator (no secrets). */
  @Get('accounts')
  async accounts() {
    return (await this.svc.pages()).map((p) => ({ id: p.id, name: p.name, simulated: p.simulated, status: p.status }));
  }

  @Get()
  list(@Query(new ZodPipe(listQuery)) q: z.infer<typeof listQuery>) {
    return this.svc.list(q.view, q.accountId);
  }

  @Get(':id')
  get(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.svc.get(id);
  }

  @Post(':id/claim')
  @Audit('messenger.claim', 'interaction')
  claim(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.svc.claim(id);
  }

  @Post(':id/reply')
  @Audit('messenger.reply', 'interaction')
  reply(@Param('id', new ParseUUIDPipe()) id: string, @Body(new ZodPipe(z.object({ text: z.string().trim().min(1).max(2000) }))) b: { text: string }) {
    return this.svc.reply(id, b.text);
  }

  @Post(':id/end')
  @Audit('messenger.end', 'interaction')
  end(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.svc.end(id);
  }

  @Put(':id/customer')
  @Audit('messenger.link_customer', 'interaction')
  link(@Param('id', new ParseUUIDPipe()) id: string, @Body(new ZodPipe(z.object({ customerId: z.string().uuid() }))) b: { customerId: string }) {
    return this.svc.linkCustomer(id, b.customerId);
  }

  @Post('simulate')
  @Audit('messenger.simulate', 'interaction')
  simulate(
    @Body(new ZodPipe(z.object({ accountId: z.string().uuid(), text: z.string().trim().min(1).max(2000), displayName: z.string().trim().max(100).optional() })))
    b: { accountId: string; text: string; displayName?: string },
  ) {
    return this.svc.simulate(b.accountId, b.text, b.displayName);
  }
}
