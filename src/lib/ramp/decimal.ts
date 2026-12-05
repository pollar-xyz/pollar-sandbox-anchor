// Fixed-point arithmetic for the REST ramp: fiat has 2 decimals, USDC and USDT 6, rates up to 7. Values are bigints at
// 12 decimals, so a product or a quotient of any two of them rounds only once, when it is formatted.
const DIGITS = 12;
const SCALE = 10n ** BigInt(DIGITS);

export type Rounding = 'down' | 'up' | 'half';

/** Parses a non-negative decimal string with at most 12 decimals. Throws on anything else. */
export function dec(value: string): bigint {
  const s = value.trim();
  if (!/^\d+(\.\d{1,12})?$/.test(s)) throw new Error(`Invalid amount: ${value}`);
  const [int, frac = ''] = s.split('.');
  return BigInt(int) * SCALE + BigInt(frac.padEnd(DIGITS, '0'));
}

/** True when `value` is a positive decimal with at most `decimals` decimals. */
export function isAmount(value: unknown, decimals: number): value is string {
  return typeof value === 'string' && new RegExp(`^\\d+(\\.\\d{1,${decimals}})?$`).test(value.trim()) && dec(value) > 0n;
}

export function mul(a: bigint, b: bigint): bigint {
  return (a * b) / SCALE;
}

export function div(a: bigint, b: bigint): bigint {
  if (b === 0n) throw new Error('Division by zero');
  return (a * SCALE) / b;
}

/** Rounds to `decimals` and keeps the scale. */
export function round(value: bigint, decimals: number, mode: Rounding): bigint {
  const step = 10n ** BigInt(DIGITS - decimals);
  const kept = value / step;
  const rest = value - kept * step;
  if (rest === 0n) return value;
  if (mode === 'up' || (mode === 'half' && rest * 2n >= step)) return (kept + 1n) * step;
  return kept * step;
}

/** Formats with exactly `decimals` decimals, rounding as asked. */
export function fmt(value: bigint, decimals: number, mode: Rounding = 'half'): string {
  const rounded = round(value, decimals, mode);
  const unit = 10n ** BigInt(DIGITS - decimals);
  const units = rounded / unit;
  const base = 10n ** BigInt(decimals);
  const int = units / base;
  return decimals > 0 ? `${int}.${(units % base).toString().padStart(decimals, '0')}` : `${int}`;
}

/** One unit of the last decimal place. */
export function ulp(decimals: number): bigint {
  return 10n ** BigInt(DIGITS - decimals);
}

/** A USDC or USDT amount in base units (6 decimals). */
export function assetUnits(value: string): bigint {
  return round(dec(value), 6, 'down') / ulp(6);
}

export function fromAssetUnits(units: bigint): string {
  return fmt(units * ulp(6), 6, 'down');
}
