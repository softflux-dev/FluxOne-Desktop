import { randomInt } from 'node:crypto';

// Legacy POS sync and migrations still use this historical reference format.
const COMPANY_CODE = 'FLX';
export const MAX_INVOICE_SEQUENCE = 99_999;

export function formatInvoiceUid(sequence) {
  return formatSaleNumber(COMPANY_CODE, sequence);
}

export function formatSaleNumber(prefix, sequence) {
  if (typeof prefix !== 'string' || !/^[A-Z]{3}$/.test(prefix)) return null;
  if (!Number.isInteger(sequence) || sequence < 1 || sequence > MAX_INVOICE_SEQUENCE) return null;
  return `${prefix}-SAL-${String(sequence).padStart(5, '0')}`;
}

export function isInvoiceUid(value) {
  return typeof value === 'string' && /^FLX-SAL-(?!00000)\d{5}$/.test(value);
}

export function isPublicInvoiceId(value) {
  return typeof value === 'string' && /^[A-Z0-9]{8}$/.test(value);
}

export function isSaleNumber(value) {
  return typeof value === 'string' && /^[A-Z]{3}-SAL-(?!00000)\d{5}$/.test(value);
}

export function generateInvoiceUid() {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  return Array.from({ length: 8 }, () => alphabet[randomInt(alphabet.length)]).join('');
}

export function withFreshInvoiceUid(write, generate = generateInvoiceUid) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const result = write(generate());
    if (result) return result;
  }
  throw new Error('Could not allocate a unique Invoice ID.');
}
