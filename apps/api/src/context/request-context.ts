import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { UnauthorizedException } from '@nestjs/common';
import type { Role } from '@crm/shared';
import type { NextFunction, Request, Response } from 'express';

export interface Principal {
  userId: string;
  sub: string;
  email: string | null;
  displayName: string | null;
  roles: Role[];
  tenant: { id: string; slug: string; name: string; defaultCountry: string; timezone: string };
  /** Every tenant slug the user may switch to. */
  tenants: string[];
}

export interface RequestContext {
  requestId: string;
  ip: string | null;
  userAgent: string | null;
  principal?: Principal;
}

const als = new AsyncLocalStorage<RequestContext>();

export function currentContext(): RequestContext | undefined {
  return als.getStore();
}

export function requirePrincipal(): Principal {
  const principal = als.getStore()?.principal;
  if (!principal) throw new UnauthorizedException();
  return principal;
}

export function setPrincipal(principal: Principal): void {
  const store = als.getStore();
  if (!store) throw new Error('Request context is not initialised');
  store.principal = principal;
}

const REQUEST_ID_RE = /^[A-Za-z0-9._-]{1,128}$/;

/** Express middleware: one context per request, plus an X-Request-Id header. */
export function requestContextMiddleware(req: Request, res: Response, next: NextFunction): void {
  const incoming = req.header('x-request-id');
  const requestId = incoming && REQUEST_ID_RE.test(incoming) ? incoming : randomUUID();
  res.setHeader('x-request-id', requestId);
  const ctx: RequestContext = {
    requestId,
    ip: req.ip ?? null,
    userAgent: req.header('user-agent')?.slice(0, 512) ?? null,
  };
  als.run(ctx, () => next());
}
