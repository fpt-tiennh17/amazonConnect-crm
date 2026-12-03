import { formatPhone, type CustomerSummary } from '@crm/shared';
import { Select } from 'antd';
import { useEffect, useRef, useState } from 'react';
import { api } from '../api';

/** Customer search-as-you-type (name, email, phone). Value is the customer id. */
export function CustomerPicker({
  value,
  onChange,
  initial,
}: {
  value?: string | null;
  onChange?: (id: string | null) => void;
  /** Label for a preselected customer before any search. */
  initial?: { id: string; name: string } | null;
}) {
  const [options, setOptions] = useState<{ value: string; label: string }[]>(
    initial ? [{ value: initial.id, label: initial.name }] : [],
  );
  const [loading, setLoading] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => {
    if (initial && !options.some((o) => o.value === initial.id)) {
      setOptions((o) => [{ value: initial.id, label: initial.name }, ...o]);
    }
  }, [initial, options]);

  const search = (q: string) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      setLoading(true);
      api<CustomerSummary[]>(`/customers?${new URLSearchParams({ q, limit: '20' })}`)
        .then((list) =>
          setOptions(
            list.map((c) => ({
              value: c.id,
              label: [c.fullName, c.primaryPhone ? formatPhone(c.primaryPhone) : null, c.externalRef]
                .filter(Boolean)
                .join(' · '),
            })),
          ),
        )
        .catch(() => setOptions([]))
        .finally(() => setLoading(false));
    }, 300);
  };

  return (
    <Select
      showSearch
      allowClear
      value={value ?? undefined}
      placeholder="Tìm theo tên, số điện thoại, email"
      filterOption={false}
      onSearch={search}
      onFocus={() => options.length <= 1 && search('')}
      onChange={(v) => onChange?.(v ?? null)}
      loading={loading}
      options={options}
      notFoundContent={loading ? 'Đang tìm...' : 'Không có kết quả'}
    />
  );
}
