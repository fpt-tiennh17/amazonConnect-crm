import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { Permission } from '@crm/shared';
import { z } from 'zod';
import { Audit, RequirePermissions } from '../auth/decorators';
import { ZodPipe } from '../common/zod-body.pipe';
import { ZnsService } from './zns.service';

const sendInput = z.object({
  accountId: z.string().uuid(),
  templateId: z.string().trim().regex(/^\d{1,20}$/),
  phone: z.string().trim().min(3).max(40),
  data: z.record(z.string().max(60), z.string().max(500)),
  customerId: z.string().uuid().nullish(),
});

@Controller('zns')
@RequirePermissions(Permission.ChannelSend)
export class ZnsController {
  constructor(private readonly zns: ZnsService) {}

  @Get('senders')
  senders() {
    return this.zns.senders();
  }

  @Get('templates')
  templates(@Query('accountId') accountId: string, @Query('refresh') refresh?: string) {
    return this.zns.templates(z.string().uuid().parse(accountId), refresh === '1');
  }

  @Post('send')
  @Audit('zns.send', 'interaction')
  send(@Body(new ZodPipe(sendInput)) b: z.infer<typeof sendInput>) {
    return this.zns.send(b);
  }
}
