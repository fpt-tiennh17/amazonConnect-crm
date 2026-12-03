import { Body, Controller, Get, Post } from '@nestjs/common';
import { Permission } from '@crm/shared';
import { Audit, RequirePermissions } from '../auth/decorators';
import { ZodPipe } from '../common/zod-body.pipe';
import { smsSendInput, taskCreateInput, type SmsSendParsed, type TaskCreateParsed } from './channel.schema';
import { ChannelsService } from './channels.service';

@Controller('channels')
export class ChannelsController {
  constructor(private readonly channels: ChannelsService) {}

  @Get('settings')
  @RequirePermissions(Permission.InteractionRead)
  settings() {
    return this.channels.settings();
  }

  @Post('sms')
  @RequirePermissions(Permission.ChannelSend)
  @Audit('channel.sms_send', 'interaction')
  sendSms(@Body(new ZodPipe(smsSendInput)) body: SmsSendParsed) {
    return this.channels.sendSms(body);
  }

  @Post('tasks')
  @RequirePermissions(Permission.ChannelSend)
  @Audit('channel.task_create', 'interaction')
  createTask(@Body(new ZodPipe(taskCreateInput)) body: TaskCreateParsed) {
    return this.channels.createTask(body);
  }
}
