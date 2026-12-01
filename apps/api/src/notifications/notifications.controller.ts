import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { Permission } from '@crm/shared';
import { z } from 'zod';
import { Audit, RequirePermissions, SkipAudit } from '../auth/decorators';
import { ZodPipe } from '../common/zod-body.pipe';
import { NotificationsService } from './notifications.service';

const listQuery = z.object({
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  unread: z
    .enum(['1', '0', 'true', 'false'])
    .optional()
    .transform((v) => v === '1' || v === 'true'),
});

const settingsInput = z.object({ notifyEmail: z.boolean() });

/** Every signed-in user has their own notifications; no extra permission needed. */
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly service: NotificationsService) {}

  @Get()
  list(@Query(new ZodPipe(listQuery)) q: z.infer<typeof listQuery>) {
    return this.service.list(q.cursor, q.limit, q.unread);
  }

  @Get('unread-count')
  unread() {
    return this.service.unread();
  }

  @Post('read-all')
  @SkipAudit()
  readAll() {
    return this.service.markRead('all');
  }

  @Post(':id/read')
  @SkipAudit()
  read(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.service.markRead([id]);
  }

  @Get('settings')
  @RequirePermissions(Permission.UserManage)
  settings() {
    return this.service.settings();
  }

  @Put('settings')
  @RequirePermissions(Permission.UserManage)
  @Audit('notification.settings.update', 'tenant')
  setSettings(@Body(new ZodPipe(settingsInput)) body: z.infer<typeof settingsInput>) {
    return this.service.setSettings(body);
  }
}
