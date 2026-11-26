import type { Settings } from '../settings';
import { dec, div, fmt, mul, round, ulp } from './decimal';
import type { RampFiat } from './fiat';

export type Direction = 'onramp' | 'offramp';
export type Denomination = 'fiat' | 'crypto';

export interface RampQuote {
  direction: Direction;
  fiat: RampFiat;
  /** Fiat the user pays (on-ramp) or receives (off-ramp), 2 decimals. */
  fiatAmount: string;
  /** USDC the user receives (on-ramp) or pays (off-ramp), 6 decimals. */
  usdcAmount: string;
  /** Fee in fiat, already inside fiatAmount. */
  feeFiat: string;
  /** Fiat per USDC. */
  rate: string;
  min: string;
  max: string;
}

export type QuoteFailure = { code: 'too_small' | 'too_large'; min: string; max: string };

export class QuoteError extends Error {
  constructor(readonly failure: QuoteFailure) {
    super(failure.code);
    this.name = 'QuoteError';
  }
}

const FIAT = 2;
const USDC = 6;
const HUNDRED = dec('100');

/** fee = fee_fixed + amount * fee_percent / 100, rounded to cents. */
function feeOn(gross: bigint, fixed: bigint, percent: bigint): bigint {
  return round(fixed + div(mul(gross, percent), HUNDRED), FIAT, 'half');
}

/**
 * Prices an order. The side the caller fixes is kept exactly; the other side rounds in the anchor's favour. Fees are
 * charged in fiat, on the fiat amount: an on-ramp converts what is left after the fee, an off-ramp pays the
 * converted amount less the fee.
 */
export function quoteRamp(
  settings: Settings,
  input: { direction: Direction; fiat: RampFiat; amount: string; denomination: Denomination },
): RampQuote {
  const ramp = settings.solana_ramp;
  const cfg = ramp[input.direction][input.fiat];
  const rate = dec(ramp.rates[input.fiat]);
  const fixed = dec(cfg.fee_fixed);
  const percent = dec(cfg.fee_percent);
  const amount = dec(input.amount);
  if (rate <= 0n) throw new Error(`No rate for ${input.fiat}`);

  let fiat: bigint;
  let usdc: bigint;
  let fee: bigint;
  if (input.direction === 'onramp') {
    if (input.denomination === 'fiat') {
      fiat = round(amount, FIAT, 'down');
      fee = feeOn(fiat, fixed, percent);
      usdc = fiat > fee ? round(div(fiat - fee, rate), USDC, 'down') : 0n;
    } else {
      usdc = round(amount, USDC, 'down');
      // fiat - fee(fiat) >= usdc * rate, solved for fiat and then walked up a cent at a time past the rounding.
      const target = mul(usdc, rate);
      fiat = round(div(mul(target + fixed, HUNDRED), HUNDRED - percent), FIAT, 'up');
      for (let i = 0; i < 100 && fiat - feeOn(fiat, fixed, percent) < target; i++) fiat += ulp(FIAT);
      fee = feeOn(fiat, fixed, percent);
    }
  } else if (input.denomination === 'crypto') {
    usdc = round(amount, USDC, 'down');
    const gross = mul(usdc, rate);
    fee = feeOn(gross, fixed, percent);
    fiat = gross > fee ? round(gross - fee, FIAT, 'down') : 0n;
  } else {
    fiat = round(amount, FIAT, 'down');
    // usdc * rate - fee(usdc * rate) >= fiat, solved for usdc and walked up a unit at a time.
    const gross = div(mul(fiat + fixed, HUNDRED), HUNDRED - percent);
    usdc = round(div(gross, rate), USDC, 'up');
    const paid = (u: bigint) => {
      const g = mul(u, rate);
      return round(g - feeOn(g, fixed, percent), FIAT, 'down');
    };
    for (let i = 0; i < 1000 && paid(usdc) < fiat; i++) usdc += ulp(USDC);
    fee = feeOn(mul(usdc, rate), fixed, percent);
  }

  const min = dec(cfg.min);
  const max = dec(cfg.max);
  const limits = { min: fmt(min, FIAT), max: fmt(max, FIAT) };
  if (fiat < min || usdc <= 0n) throw new QuoteError({ code: 'too_small', ...limits });
  if (fiat > max) throw new QuoteError({ code: 'too_large', ...limits });

  return {
    direction: input.direction,
    fiat: input.fiat,
    fiatAmount: fmt(fiat, FIAT),
    usdcAmount: fmt(usdc, USDC),
    feeFiat: fmt(fee, FIAT),
    rate: ramp.rates[input.fiat],
    ...limits,
  };
}
