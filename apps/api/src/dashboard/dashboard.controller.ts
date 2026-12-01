import { Body, Controller, Get, HttpCode, Put } from '@nestjs/common';
import { Permission } from '@crm/shared';
import { z } from 'zod';
import { RequirePermissions, SkipAudit } from '../auth/decorators';
import { ZodPipe } from '../common/zod-body.pipe';
import { DashboardService } from './dashboard.service';

const presenceInput = z.object({ state: z.string().trim().min(1).max(64) });

@Controller()
export class DashboardController {
  constructor(private readonly dashboard: DashboardService) {}

  @Get('dashboard/realtime')
  @RequirePermissions(Permission.DashboardView)
  realtime() {
    return this.dashboard.realtime();
  }

  /** Heartbeat from the agent's CCP with its current state (every ~45s and on change). */
  @Put('softphone/presence')
  @HttpCode(204)
  @RequirePermissions(Permission.SoftphoneUse)
  @SkipAudit()
  async presence(@Body(new ZodPipe(presenceInput)) body: z.infer<typeof presenceInput>): Promise<void> {
    await this.dashboard.presence(body.state);
  }
}
