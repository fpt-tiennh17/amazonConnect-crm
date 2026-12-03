import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { Permission } from '@crm/shared';
import { z } from 'zod';
import { Audit, RequirePermissions } from '../auth/decorators';
import { ZodPipe } from '../common/zod-body.pipe';
import {
  contactEventInput,
  dispositionSubmit,
  interactionListQuery,
  linkCustomerInput,
  type ContactEventParsed,
  type DispositionSubmitParsed,
  type InteractionListQuery,
} from './interaction.schema';
import { InteractionsService } from './interactions.service';

@Controller('interactions')
export class InteractionsController {
  constructor(private readonly service: InteractionsService) {}

  @Get()
  @RequirePermissions(Permission.InteractionRead)
  list(@Query(new ZodPipe(interactionListQuery)) q: InteractionListQuery) {
    return this.service.list(q);
  }

  @Get(':id')
  @RequirePermissions(Permission.InteractionRead)
  get(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.service.get(id);
  }

  /** Lifecycle events from the agent's embedded CCP (incoming / connected / ended). */
  @Post('events')
  @HttpCode(200)
  @RequirePermissions(Permission.InteractionWrite)
  @Audit('interaction.event', 'interaction')
  event(@Body(new ZodPipe(contactEventInput)) body: ContactEventParsed) {
    return this.service.recordEvent(body);
  }

  @Put(':id/disposition')
  @RequirePermissions(Permission.InteractionWrite)
  @Audit('interaction.disposition', 'interaction')
  disposition(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(dispositionSubmit)) body: DispositionSubmitParsed,
  ) {
    return this.service.setDisposition(id, body);
  }

  @Put(':id/customer')
  @RequirePermissions(Permission.InteractionWrite)
  @Audit('interaction.link_customer', 'interaction')
  linkCustomer(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(linkCustomerInput)) body: z.infer<typeof linkCustomerInput>,
  ) {
    return this.service.linkCustomer(id, body.customerId);
  }
}
