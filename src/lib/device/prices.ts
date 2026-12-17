/**
 * Typical retail price of one pack (20 sticks) of TEREA / HEETS, per country, in local
 * currency. Looked up 2026-12-14 (sources in docs/PRICES.md). Prices vary by variant and shop;
 * the user can override them in the app, which is saved in this browser.
 */
export interface PackPrice {
  country: string;
  currency: string;
  pack: number;
  note: string;
}

export const PACK_PRICES: Record<string, PackPrice> = {
  DK: {
    country: 'Denmark',
    currency: 'DKK',
    pack: 53,
    note: 'TEREA, shops; 500–530 kr per carton',
  },
  DE: { country: 'Germany', currency: 'EUR', pack: 7.8, note: 'TEREA standard pack' },
  IT: { country: 'Italy', currency: 'EUR', pack: 5.5, note: 'TEREA and HEETS, ADM price list' },
  JP: { country: 'Japan', currency: 'JPY', pack: 640, note: 'TEREA from 1 Oct 2026' },
};

/** Time zone → country, for the countries above. No network lookup (keeps the visitor's IP private). */
const ZONES: Record<string, string> = {
  'Europe/Copenhagen': 'DK',
  'Europe/Berlin': 'DE',
  'Europe/Busingen': 'DE',
  'Europe/Rome': 'IT',
  'Asia/Tokyo': 'JP',
};

/** Best guess of the visitor's country: time zone first, then the browser language's region. */
export function guessCountry(): string | undefined {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (zone && ZONES[zone]) return ZONES[zone];
  } catch {
    /* ignore */
  }
  for (const lang of navigator.languages ?? [navigator.language]) {
    const region = lang.split('-')[1]?.toUpperCase();
    if (region && region.length === 2) return region;
  }
  return undefined;
}

const KEY = 'iqos.priceCountry';

/** Country picked by the user (saved in this browser), else the guessed one, if we have its price. */
export function loadCountry(): string | undefined {
  const saved = localStorage.getItem(KEY);
  if (saved && PACK_PRICES[saved]) return saved;
  const c = guessCountry();
  return c && PACK_PRICES[c] ? c : undefined;
}

export function saveCountry(code: string): void {
  localStorage.setItem(KEY, code);
}

/** Currency guess for a manual entry when no table entry matched. */
export function localCurrency(): string {
  const c = guessCountry();
  if (c && PACK_PRICES[c]) return PACK_PRICES[c].currency;
  const map: Record<string, string> = {
    GB: 'GBP',
    US: 'USD',
    CH: 'CHF',
    SE: 'SEK',
    NO: 'NOK',
    PL: 'PLN',
  };
  return (c && map[c]) || 'EUR';
}

export function money(amount: number, currency: string): string {
  return new Intl.NumberFormat(undefined, {
    style: 'currency',
    currency,
    minimumFractionDigits: amount >= 100 || Number.isInteger(amount) ? 0 : 2,
    maximumFractionDigits: amount >= 100 ? 0 : 2,
  }).format(amount);
}
