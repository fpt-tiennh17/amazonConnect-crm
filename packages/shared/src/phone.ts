import { parsePhoneNumberFromString, type CountryCode } from 'libphonenumber-js';

/**
 * Normalises user input or a CCP/CTR endpoint to E.164 (+84901234567).
 * National formats are read with the tenant's default country (VN: 0901 234 567).
 * Returns null when the input is not a plausible phone number.
 */
export function normalizePhone(raw: string | null | undefined, defaultCountry = 'VN'): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace(/^tel:/i, '');
  if (!cleaned) return null;
  const parsed = parsePhoneNumberFromString(cleaned, defaultCountry as CountryCode);
  if (!parsed || !parsed.isPossible()) return null;
  return parsed.number;
}

/** Human-friendly display: national format for the default country, international otherwise. */
export function formatPhone(e164: string | null | undefined, defaultCountry = 'VN'): string {
  if (!e164) return '';
  const parsed = parsePhoneNumberFromString(e164);
  if (!parsed) return e164;
  return parsed.country === defaultCountry ? parsed.formatNational() : parsed.formatInternational();
}

/** Masks all but the last 3 digits, for lists shown to roles without customer access. */
export function maskPhone(e164: string | null | undefined): string {
  if (!e164) return '';
  return e164.replace(/\d(?=\d{3})/g, '•');
}
