/** Default call outcomes seeded for a new tenant (see migrate.ts). Tenants edit them afterwards. */
export const DEFAULT_DISPOSITIONS: { code: string; label: string; requiresNote: boolean; sortOrder: number }[] = [
  { code: 'RESOLVED', label: 'Đã giải quyết', requiresNote: false, sortOrder: 10 },
  { code: 'FOLLOW_UP', label: 'Cần gọi lại / theo dõi', requiresNote: true, sortOrder: 20 },
  { code: 'COMPLAINT', label: 'Khiếu nại', requiresNote: true, sortOrder: 30 },
  { code: 'SALES_INTERESTED', label: 'Quan tâm sản phẩm', requiresNote: false, sortOrder: 40 },
  { code: 'SALES_NOT_INTERESTED', label: 'Không quan tâm', requiresNote: false, sortOrder: 50 },
  { code: 'NO_ANSWER', label: 'Không nghe máy', requiresNote: false, sortOrder: 60 },
  { code: 'WRONG_NUMBER', label: 'Nhầm số', requiresNote: false, sortOrder: 70 },
  { code: 'DO_NOT_CALL', label: 'Yêu cầu không gọi lại', requiresNote: false, sortOrder: 80 },
  { code: 'OTHER', label: 'Khác', requiresNote: true, sortOrder: 90 },
];
