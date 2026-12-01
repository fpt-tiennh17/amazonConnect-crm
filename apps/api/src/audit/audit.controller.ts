import { Controller, Get, Query } from '@nestjs/common';
import { Permission } from '@crm/shared';
import { z } from 'zod';
import { Audit, RequirePermissions } from '../auth/decorators';
import { ZodPipe } from '../common/zod-body.pipe';
import { AuditService } from './audit.service';

const listQuery = z.object({
  cursor: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

@Controller('audit-logs')
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  /** Checks the tamper-evident hash chain of this tenant's audit log. */
  @Get('verify')
  @RequirePermissions(Permission.AuditRead)
  @Audit('audit.verify', 'audit_log')
  verify() {
    return this.audit.verify();
  }

  @Get()
  @RequirePermissions(Permission.AuditRead)
  list(@Query(new ZodPipe(listQuery)) query: z.infer<typeof listQuery>) {
    return this.audit.list(query.cursor, query.limit);
  }
}
