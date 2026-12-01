import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { Permission } from '@crm/shared';
import { Audit, RequirePermissions } from '../auth/decorators';
import { ZodPipe } from '../common/zod-body.pipe';
import { connectInstanceInput, type ConnectInstanceInputParsed } from './connect-instance.schema';
import { ConnectInstancesService } from './connect-instances.service';
import { ConnectivityService } from './connectivity.service';

@Controller('connect-instances')
export class ConnectInstancesController {
  constructor(
    private readonly service: ConnectInstancesService,
    private readonly connectivity: ConnectivityService,
  ) {}

  /** Read-only probes of the AWS permissions and resources this instance needs. */
  @Post(':id/check')
  @RequirePermissions(Permission.ConnectInstanceManage)
  @Audit('connect_instance.check', 'connect_instance')
  check(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.connectivity.check(id);
  }

  @Get()
  @RequirePermissions(Permission.ConnectInstanceRead)
  list() {
    return this.service.list();
  }

  @Post()
  @RequirePermissions(Permission.ConnectInstanceManage)
  @Audit('connect_instance.create', 'connect_instance')
  create(@Body(new ZodPipe(connectInstanceInput)) body: ConnectInstanceInputParsed) {
    return this.service.create(body);
  }

  @Put(':id')
  @RequirePermissions(Permission.ConnectInstanceManage)
  @Audit('connect_instance.update', 'connect_instance')
  update(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(connectInstanceInput)) body: ConnectInstanceInputParsed,
  ) {
    return this.service.update(id, body);
  }

  @Delete(':id')
  @RequirePermissions(Permission.ConnectInstanceManage)
  @Audit('connect_instance.delete', 'connect_instance')
  remove(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.service.remove(id);
  }
}
