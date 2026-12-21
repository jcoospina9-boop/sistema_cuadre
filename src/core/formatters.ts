export const BOGOTA_TIMEZONE = 'America/Bogota';

const SPANISH_WEEKDAYS = [
  'domingo',
  'lunes',
  'martes',
  'miércoles',
  'jueves',
  'viernes',
  'sábado',
];

const SPANISH_MONTHS = [
  'enero',
  'febrero',
  'marzo',
  'abril',
  'mayo',
  'junio',
  'julio',
  'agosto',
  'septiembre',
  'octubre',
  'noviembre',
  'diciembre',
];

/**
 * Formats integer Colombian pesos as "$386.595" or "-$12.500".
 */
export function formatCOP(value: number): string {
  const rounded = Math.round(Number.isFinite(value) ? value : 0);
  const negative = rounded < 0;
  const abs = Math.abs(rounded);
  const formatted = abs.toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return negative ? `-$${formatted}` : `$${formatted}`;
}

/**
 * Returns today's date in America/Bogota as YYYY-MM-DD.
 */
export function getTodayBogota(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: BOGOTA_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);

  const year = parts.find((p) => p.type === 'year')?.value ?? '2026';
  const month = parts.find((p) => p.type === 'month')?.value ?? '01';
  const day = parts.find((p) => p.type === 'day')?.value ?? '01';
  return `${year}-${month}-${day}`;
}

/**
 * Formats YYYY-MM-DD as Colombian long Spanish date matching Sika Center PDF:
 * e.g. "2026-12-17" -> "jueves, diciembre 17, 2026"
 */
export function formatLongSpanishDate(isoDate: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate.trim());
  if (!match) {
    return isoDate;
  }
  const year = Number(match[1]);
  const monthIdx = Number(match[2]) - 1;
  const day = Number(match[3]);
  const utcDate = new Date(Date.UTC(year, monthIdx, day, 12, 0, 0));
  const weekday = SPANISH_WEEKDAYS[utcDate.getUTCDay()] ?? '';
  const monthName = SPANISH_MONTHS[monthIdx] ?? '';
  return `${weekday}, ${monthName} ${day}, ${year}`;
}

/**
 * Formats YYYY-MM-DD as DD/MM/YYYY.
 */
export function formatShortDateCO(isoDate: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate.trim());
  if (!match) return isoDate;
  return `${match[3]}/${match[2]}/${match[1]}`;
}

/**
 * Normalizes strings for accent-insensitive, case-insensitive matching.
 */
export function normalizeText(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Parses Colombian or numeric currency amounts into integer COP.
 * Supports: 26894, "265.158,00", "$ 265.158", "(45.000)", "1,234.56", "265.158".
 */
export function parseColombianNumber(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return null;
    return Math.round(raw);
  }

  let str = String(raw).trim();
  if (!str) return null;

  let negative = false;
  if (str.startsWith('(') && str.endsWith(')')) {
    negative = true;
    str = str.slice(1, -1).trim();
  }

  // Strip currency symbols and spaces
  str = str.replace(/[$COPcop\s]/g, '');
  if (str.startsWith('-')) {
    negative = !negative;
    str = str.slice(1);
  } else if (str.startsWith('+')) {
    str = str.slice(1);
  }

  if (!str || !/\d/.test(str)) return null;

  const hasDot = str.includes('.');
  const hasComma = str.includes(',');

  let normalized = str;

  if (hasDot && hasComma) {
    const lastDot = str.lastIndexOf('.');
    const lastComma = str.lastIndexOf(',');
    if (lastComma > lastDot) {
      // Colombian / European: 265.158,00
      normalized = str.replace(/\./g, '').replace(',', '.');
    } else {
      // US: 265,158.00
      normalized = str.replace(/,/g, '');
    }
  } else if (hasComma && !hasDot) {
    // Check if comma is decimal (1-2 digits after) or thousands (3 digits after, repeated)
    const parts = str.split(',');
    if (parts.length === 2 && parts[1].length <= 2) {
      normalized = `${parts[0]}.${parts[1]}`;
    } else if (parts.slice(1).every((p) => p.length === 3)) {
      normalized = parts.join('');
    } else {
      normalized = str.replace(',', '.');
    }
  } else if (hasDot && !hasComma) {
    const parts = str.split('.');
    if (parts.length > 2 || (parts.length === 2 && parts[1].length === 3)) {
      // Colombian thousands separator: 265.158 or 1.250.000
      normalized = parts.join('');
    } else {
      // Decimal point: 265158.00
      normalized = str;
    }
  }

  const parsed = Number(normalized);
  if (!Number.isFinite(parsed)) return null;
  const rounded = Math.round(parsed);
  // Prevent accidental 20-digit typos from overflowing BIGINT / safe integer math
  if (Math.abs(rounded) > 999_999_999_999) return null;
  return negative ? -rounded : rounded;
}

/**
 * Verifies a YYYY-MM-DD string represents an actual calendar date (rejects e.g. 2026-02-31).
 */
export function isValidIsoDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return false;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const utc = new Date(Date.UTC(y, m - 1, d));
  return (
    utc.getUTCFullYear() === y &&
    utc.getUTCMonth() === m - 1 &&
    utc.getUTCDate() === d
  );
}

/**
 * Parses Excel serial numbers, JS Dates, or Spanish/ISO date strings (with optional a. m./p. m. time)
 * into YYYY-MM-DD (America/Bogota).
 */
export function parseErpDateToBogotaIso(raw: unknown): string | null {
  if (raw === null || raw === undefined || raw === '') return null;

  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    return getTodayBogota(raw);
  }

  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 20000 && raw < 100000) {
    // Excel serial date (accounting for Excel's 1900 leap year bug)
    const utcMs = Date.UTC(1899, 11, 30) + Math.floor(raw) * 86_400_000;
    const d = new Date(utcMs);
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, '0');
    const day = String(d.getUTCDate()).padStart(2, '0');
    const iso = `${y}-${m}-${day}`;
    return isValidIsoDate(iso) ? iso : null;
  }

  const str = String(raw).trim();
  if (!str) return null;

  // Numeric string representing Excel serial
  if (/^\d{5}(?:\.\d+)?$/.test(str)) {
    const serial = Number(str);
    return parseErpDateToBogotaIso(serial);
  }

  // ISO format: YYYY-MM-DD or YYYY/MM/DD (with optional time)
  const isoMatch = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/.exec(str);
  if (isoMatch) {
    const y = Number(isoMatch[1]);
    const m = Number(isoMatch[2]);
    const d = Number(isoMatch[3]);
    const candidate = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    if (isValidIsoDate(candidate)) {
      return candidate;
    }
  }

  // Colombian / Latin format: DD/MM/YYYY or DD-MM-YYYY (with optional time and a. m. / p. m.)
  const coMatch = /^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})/.exec(str);
  if (coMatch) {
    const d = Number(coMatch[1]);
    const m = Number(coMatch[2]);
    let y = Number(coMatch[3]);
    if (y < 100) y += 2000;
    const candidate = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    if (isValidIsoDate(candidate)) {
      return candidate;
    }
  }

  return null;
}
