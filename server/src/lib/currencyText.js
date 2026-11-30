import { getProfile } from '../models/store.model.js';

// Money text for server-generated messages (activity log, notifications): uses the company
// currency from the synced store profile; unset / PKR keeps the original "Rs.".
const SYMBOLS = { USD: '$', EUR: '€', GBP: '£', SAR: '﷼' };

export function currencyPrefix() {
  const code = String(getProfile()?.currency || 'PKR').trim().toUpperCase();
  if (code === 'PKR') return 'Rs. ';
  return SYMBOLS[code] || `${code} `;
}

export const moneyText = (n) => `${currencyPrefix()}${Number(n).toFixed(2)}`;
