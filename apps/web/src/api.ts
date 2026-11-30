import { TENANT_HEADER } from '@crm/shared';
import { getAccessToken } from './auth';

const TENANT_STORAGE_KEY = 'crm.activeTenant';

export function getActiveTenant(): string | null {
  return localStorage.getItem(TENANT_STORAGE_KEY);
}

export function setActiveTenant(slug: string): void {
  localStorage.setItem(TENANT_STORAGE_KEY, slug);
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly body: unknown,
  ) {
    super(message);
  }
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set('authorization', `Bearer ${await getAccessToken()}`);
  const tenant = getActiveTenant();
  if (tenant) headers.set(TENANT_HEADER, tenant);
  if (init.body && !headers.has('content-type')) headers.set('content-type', 'application/json');

  const res = await fetch(`/api${path}`, { ...init, headers });
  const text = await res.text();
  const body: unknown = text ? JSON.parse(text) : null;
  if (!res.ok) {
    const raw = body && typeof body === 'object' && 'message' in body ? (body as { message: unknown }).message : null;
    const message = typeof raw === 'string' && raw ? raw : res.statusText;
    throw new ApiError(res.status, message, body);
  }
  return body as T;
}
