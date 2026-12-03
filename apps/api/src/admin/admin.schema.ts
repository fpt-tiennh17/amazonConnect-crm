import { isValidTenantSlug, TENANT_ASSIGNABLE_ROLES, TENANT_STATUSES, type Role } from '@crm/shared';
import { z } from 'zod';

const name = z
  .string()
  .trim()
  .max(100)
  .nullish()
  .transform((v) => v || null);

const roles = z
  .array(z.enum(TENANT_ASSIGNABLE_ROLES as [Role, ...Role[]]))
  .max(TENANT_ASSIGNABLE_ROLES.length)
  .transform((a) => [...new Set(a)]);

export const username = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9][a-z0-9._-]{2,63}$/, 'Tên đăng nhập 3–64 ký tự: chữ thường, số, dấu chấm, gạch');

export const adminUserCreateInput = z.object({
  username,
  email: z.string().trim().toLowerCase().email('Email không hợp lệ').max(254),
  firstName: name,
  lastName: name,
  roles: roles.refine((a) => a.length > 0, 'Chọn ít nhất một vai trò'),
});
export type AdminUserCreateParsed = z.infer<typeof adminUserCreateInput>;

export const adminUserUpdateInput = z
  .object({
    email: z.string().trim().toLowerCase().email('Email không hợp lệ').max(254).optional(),
    firstName: name.optional(),
    lastName: name.optional(),
    enabled: z.boolean().optional(),
    roles: roles.optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Không có gì để cập nhật');
export type AdminUserUpdateParsed = z.infer<typeof adminUserUpdateInput>;

const timezone = z
  .string()
  .max(64)
  .refine((tz) => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: tz });
      return true;
    } catch {
      return false;
    }
  }, 'Múi giờ không hợp lệ');

const country = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{2}$/, 'Mã quốc gia 2 chữ (VN)');

export const tenantCreateInput = z.object({
  slug: z.string().trim().toLowerCase().refine(isValidTenantSlug, 'Mã tenant 2–63 ký tự: chữ thường, số, gạch ngang'),
  name: z.string().trim().min(1).max(200),
  defaultCountry: country.default('VN'),
  timezone: timezone.default('Asia/Ho_Chi_Minh'),
  admin: z.object({
    username,
    email: z.string().trim().toLowerCase().email('Email không hợp lệ').max(254),
    firstName: name,
    lastName: name,
  }),
});
export type TenantCreateParsed = z.infer<typeof tenantCreateInput>;

export const tenantUpdateInput = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    status: z.enum(TENANT_STATUSES).optional(),
    defaultCountry: country.optional(),
    timezone: timezone.optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Không có gì để cập nhật');
export type TenantUpdateParsed = z.infer<typeof tenantUpdateInput>;
