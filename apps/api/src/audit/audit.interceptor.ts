import { CallHandler, ExecutionContext, HttpException, Injectable, NestInterceptor } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import { Observable, tap } from 'rxjs';
import { AUDIT_META, AUDIT_SKIP, type AuditMeta } from '../auth/decorators';
import { AuditService } from './audit.service';

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** Writes an audit event for every mutating request and for routes marked with @Audit. */
@Injectable()
export class AuditInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    private readonly audit: AuditService,
  ) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (ctx.getType() !== 'http') return next.handle();
    if (this.reflector.get<boolean | undefined>(AUDIT_SKIP, ctx.getHandler())) return next.handle();
    const req = ctx.switchToHttp().getRequest<Request>();
    const res = ctx.switchToHttp().getResponse<Response>();
    const meta = this.reflector.get<AuditMeta | undefined>(AUDIT_META, ctx.getHandler());
    if (!meta && !MUTATING.has(req.method)) return next.handle();

    const routePath = (req.route as { path?: string } | undefined)?.path ?? req.path;
    const action = meta?.action ?? `${req.method} ${routePath}`;
    const paramId = typeof req.params?.id === 'string' ? req.params.id : null;

    return next.handle().pipe(
      tap({
        next: (body) => {
          const bodyId = body && typeof body === 'object' && 'id' in body ? String((body as { id: unknown }).id) : null;
          void this.audit.record({
            action,
            targetType: meta?.targetType ?? null,
            targetId: paramId ?? bodyId,
            statusCode: res.statusCode,
          });
        },
        error: (err: unknown) => {
          void this.audit.record({
            action,
            targetType: meta?.targetType ?? null,
            targetId: paramId,
            statusCode: err instanceof HttpException ? err.getStatus() : 500,
            metadata: { outcome: 'failed' },
          });
        },
      }),
    );
  }
}
