const COMPANY_CODE = 'FLX';
const INVOICE_PREFIX = `${COMPANY_CODE}-SAL-`;
export const MAX_INVOICE_SEQUENCE = 99_999;

export function formatInvoiceUid(sequence) {
  if (!Number.isInteger(sequence) || sequence < 1 || sequence > MAX_INVOICE_SEQUENCE) return null;
  return `${INVOICE_PREFIX}${String(sequence).padStart(5, '0')}`;
}

export function isInvoiceUid(value) {
  return typeof value === 'string' && /^FLX-SAL-(?!00000)\d{5}$/.test(value);
}
