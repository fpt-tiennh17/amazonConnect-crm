import { Controller, Get, Query } from '@nestjs/common';
import { Permission, type ReportRange } from '@crm/shared';
import { z } from 'zod';
import { RequirePermissions } from '../auth/decorators';
import { ZodPipe } from '../common/zod-body.pipe';
import { ReportsService } from './reports.service';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Ngày dạng YYYY-MM-DD');
export const reportRangeQuery = z
  .object({ from: date, to: date })
  .refine((r) => r.from <= r.to, 'Ngày bắt đầu phải trước ngày kết thúc');

@Controller('reports')
@RequirePermissions(Permission.ReportView)
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Get('interactions')
  interactions(@Query(new ZodPipe(reportRangeQuery)) r: ReportRange) {
    return this.reports.interactions(r);
  }

  @Get('agents')
  agents(@Query(new ZodPipe(reportRangeQuery)) r: ReportRange) {
    return this.reports.agents(r);
  }

  @Get('campaigns')
  campaigns(@Query(new ZodPipe(reportRangeQuery)) r: ReportRange) {
    return this.reports.campaigns(r);
  }

  @Get('sla')
  sla(@Query(new ZodPipe(reportRangeQuery)) r: ReportRange) {
    return this.reports.sla(r);
  }
}
