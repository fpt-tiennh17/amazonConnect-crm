import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { normalizePhone, Permission, type PhoneLookupResponse } from '@crm/shared';
import { z } from 'zod';
import { Audit, CurrentPrincipal, RequirePermissions } from '../auth/decorators';
import { ZodPipe } from '../common/zod-body.pipe';
import type { Principal } from '../context/request-context';
import {
  customerInput,
  customerSearchQuery,
  phoneLookupQuery,
  type CustomerInputParsed,
} from './customer.schema';
import { CustomersService } from './customers.service';

@Controller('customers')
export class CustomersController {
  constructor(private readonly customers: CustomersService) {}

  @Get()
  @RequirePermissions(Permission.CustomerRead)
  search(@Query(new ZodPipe(customerSearchQuery)) query: z.infer<typeof customerSearchQuery>) {
    return this.customers.search(query.q, query.limit);
  }

  /** Screen-pop lookup by caller number. */
  @Get('lookup')
  @RequirePermissions(Permission.CustomerRead)
  async lookup(
    @Query(new ZodPipe(phoneLookupQuery)) query: z.infer<typeof phoneLookupQuery>,
    @CurrentPrincipal() p: Principal,
  ): Promise<PhoneLookupResponse> {
    const phone = normalizePhone(query.phone, p.tenant.defaultCountry);
    return { phone, matches: phone ? await this.customers.lookupByPhone(phone) : [] };
  }

  /** Opening a customer profile is audited: it exposes personal data. */
  @Get(':id')
  @RequirePermissions(Permission.CustomerRead)
  @Audit('customer.view', 'customer')
  get(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.customers.get(id);
  }

  @Post()
  @RequirePermissions(Permission.CustomerManage)
  @Audit('customer.create', 'customer')
  create(@Body(new ZodPipe(customerInput)) body: CustomerInputParsed) {
    return this.customers.create(body);
  }

  @Put(':id')
  @RequirePermissions(Permission.CustomerManage)
  @Audit('customer.update', 'customer')
  update(@Param('id', new ParseUUIDPipe()) id: string, @Body(new ZodPipe(customerInput)) body: CustomerInputParsed) {
    return this.customers.update(id, body);
  }
}
