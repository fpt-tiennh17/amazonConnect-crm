import { Controller, Get, Inject, ServiceUnavailableException } from '@nestjs/common';
import type { Pool } from 'pg';
import { Public } from '../auth/decorators';
import { PG_POOL } from '../db/db.tokens';

@Controller('health')
@Public()
export class HealthController {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  /** Process is up. */
  @Get('live')
  live() {
    return { status: 'ok' };
  }

  /** Process can serve traffic (database reachable). */
  @Get()
  async ready() {
    try {
      await this.pool.query('select 1');
      return { status: 'ok', db: 'ok' };
    } catch {
      throw new ServiceUnavailableException({ status: 'error', db: 'unreachable' });
    }
  }
}
