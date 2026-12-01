/** Minimal RFC 4180 CSV parser (quoted fields, "" escapes, CRLF). Comma or semicolon separated. */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^﻿/, '');
  const firstLine = src.split(/\r?\n/, 1)[0] ?? '';
  const sep = (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ';' : ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === sep) {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(field);
      if (row.some((f) => f.trim() !== '')) rows.push(row);
      row = [];
      field = '';
    } else field += ch;
  }
  row.push(field);
  if (row.some((f) => f.trim() !== '')) rows.push(row);
  return rows;
}

const PHONE_HEADERS = ['phone', 'sdt', 'so_dien_thoai', 'số điện thoại', 'dien_thoai', 'mobile'];
const NAME_HEADERS = ['name', 'ten', 'ho_ten', 'họ tên', 'tên', 'full_name', 'khach_hang'];

export interface CsvContactRows {
  rows: { phone: string; name: string | null; data: Record<string, string> }[];
  error: string | null;
}

/** First row is the header. The phone column is required; other columns become call data shown to the agent. */
export function csvToContacts(text: string): CsvContactRows {
  const all = parseCsv(text);
  if (all.length < 2) return { rows: [], error: 'File cần dòng tiêu đề và ít nhất một dòng dữ liệu' };
  const header = all[0].map((h) => h.trim());
  const lower = header.map((h) => h.toLowerCase());
  const phoneIdx = lower.findIndex((h) => PHONE_HEADERS.includes(h));
  if (phoneIdx < 0) return { rows: [], error: `Không thấy cột số điện thoại (${PHONE_HEADERS.slice(0, 3).join(', ')})` };
  const nameIdx = lower.findIndex((h) => NAME_HEADERS.includes(h));
  const rows = all.slice(1).map((r) => {
    const data: Record<string, string> = {};
    header.forEach((h, i) => {
      if (i !== phoneIdx && i !== nameIdx && h && r[i]?.trim()) data[h.slice(0, 64)] = r[i].trim().slice(0, 500);
    });
    return { phone: (r[phoneIdx] ?? '').trim(), name: nameIdx >= 0 ? r[nameIdx]?.trim() || null : null, data };
  });
  return { rows, error: null };
}
