export interface FormattedCell {
  text: string;
  align: 'left' | 'right';
  isNull: boolean;
}

export const NUMERIC = /^(TINYINT|SMALLINT|INTEGER|BIGINT|HUGEINT|UTINYINT|USMALLINT|UINTEGER|UBIGINT|FLOAT|DOUBLE|DECIMAL)/;
const formatters = new Map<string, Intl.NumberFormat>();

function numberFormat(locale: string): Intl.NumberFormat {
  let f = formatters.get(locale);
  if (!f) {
    f = new Intl.NumberFormat(locale, { maximumFractionDigits: 20, useGrouping: true });
    formatters.set(locale, f);
  }
  return f;
}

/** Display text for one result cell. `locale` controls digit grouping. */
export function formatCell(value: unknown, duckType: string, locale: string = navigator.language): FormattedCell {
  if (value === null || value === undefined) return { text: 'NULL', align: 'left', isNull: true };
  const numeric = NUMERIC.test(duckType);
  return { text: valueText(value, duckType, numeric ? numberFormat(locale) : null), align: numeric ? 'right' : 'left', isNull: false };
}

/**
 * Text for a non-null value. With `nf`, numbers are locale-grouped; without it they are
 * plain (used for CSV export).
 */
export function valueText(value: unknown, duckType: string, nf: Intl.NumberFormat | null): string {
  const decimal = /^DECIMAL\(\d+,(\d+)\)/.exec(duckType);
  if (decimal) return decimalText(value, Number(decimal[1]), nf);
  if (typeof value === 'number') {
    if (duckType === 'DATE' || duckType.startsWith('TIMESTAMP')) {
      const d = new Date(value);
      // DuckDB's ±infinity dates fall outside the JS Date range.
      if (Number.isNaN(d.getTime())) return value > 0 ? 'infinity' : '-infinity';
      return duckType === 'DATE' ? d.toISOString().slice(0, 10) : d.toISOString();
    }
    return nf ? nf.format(value) : String(value);
  }
  if (typeof value === 'bigint') {
    if (duckType === 'TIME') return timeText(value);
    return nf ? nf.format(value) : value.toString();
  }
  if (typeof value === 'string') return value;
  if (typeof value === 'boolean') return String(value);
  if (value instanceof Uint8Array) return blobText(value);
  return jsonText(value);
}

function decimalText(value: unknown, scale: number, nf: Intl.NumberFormat | null): string {
  if (typeof value === 'number') return value.toFixed(scale);
  // Arrow decimals stringify to their unscaled integer digits.
  const raw = String(value);
  const negative = raw.startsWith('-');
  const digits = (negative ? raw.slice(1) : raw).padStart(scale + 1, '0');
  const intPart = digits.slice(0, digits.length - scale);
  const frac = digits.slice(digits.length - scale);
  const grouped = nf ? nf.format(BigInt(intPart)) : intPart;
  return `${negative ? '-' : ''}${grouped}${scale > 0 ? `.${frac}` : ''}`;
}

function timeText(micros: bigint): string {
  const totalSeconds = Number(micros / 1_000_000n);
  const frac = Number(micros % 1_000_000n);
  const pad = (n: number) => String(n).padStart(2, '0');
  const base = `${pad(Math.floor(totalSeconds / 3600))}:${pad(Math.floor(totalSeconds / 60) % 60)}:${pad(totalSeconds % 60)}`;
  return frac ? `${base}.${String(frac).padStart(6, '0')}` : base;
}

function blobText(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) out += `\\x${b.toString(16).toUpperCase().padStart(2, '0')}`;
  return out;
}

/** Compact JSON for nested values; bigints are written as bare numbers (JSON.stringify throws on them). */
export function jsonText(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : JSON.stringify(String(value));
  if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (value instanceof Uint8Array) return JSON.stringify(blobText(value));
  const asJson = typeof (value as { toJSON?: unknown }).toJSON === 'function' ? (value as { toJSON(): unknown }).toJSON() : value;
  if (asJson !== value) return jsonText(asJson);
  if (Array.isArray(value) || ArrayBuffer.isView(value)) return `[${Array.from(value as ArrayLike<unknown>, jsonText).join(',')}]`;
  if (typeof value === 'object' && Symbol.iterator in value && !(value instanceof Map)) return jsonText([...(value as Iterable<unknown>)]);
  if (value instanceof Map) return jsonText(Object.fromEntries(value));
  return `{${Object.entries(value as object).map(([k, v]) => `${JSON.stringify(k)}:${jsonText(v)}`).join(',')}}`;
}
