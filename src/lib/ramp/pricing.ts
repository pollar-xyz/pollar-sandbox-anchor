import type { Settings } from '../settings';
import { dec, div, fmt, mul, round, ulp } from './decimal';
import type { RampFiat } from './fiat';
import { rampConfig, type RampChain } from './pairs';

export type Direction = 'onramp' | 'offramp';
export type Denomination = 'fiat' | 'crypto';

export interface RampQuote {
  direction: Direction;
  fiat: RampFiat;
  /** Fiat the user pays (on-ramp) or receives (off-ramp), 2 decimals. */
  fiatAmount: string;
  /** The crypto asset (USDC or USDT) the user receives (on-ramp) or pays (off-ramp), 6 decimals. */
  cryptoAmount: string;
  /** Fee in fiat, already inside fiatAmount. */
  feeFiat: string;
  /** Fiat per unit of the crypto asset. */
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
const CRYPTO = 6;
const HUNDRED = dec('100');

/** fee = fee_fixed + amount * fee_percent / 100, rounded to cents. */
function feeOn(gross: bigint, fixed: bigint, percent: bigint): bigint {
  return round(fixed + div(mul(gross, percent), HUNDRED), FIAT, 'half');
}

/**
 * Prices an order. The side the caller fixes is kept exactly; the other side rounds in the anchor's favour. Fees are
 * charged in fiat, on the fiat amount: an on-ramp converts what is left after the fee, an off-ramp pays the
 * converted amount less the fee. `chain` picks the settings, Solana's when omitted.
 */
export function quoteRamp(
  settings: Settings,
  input: { chain?: RampChain; direction: Direction; fiat: RampFiat; amount: string; denomination: Denomination },
): RampQuote {
  const ramp = rampConfig(settings, input.chain ?? 'solana');
  const cfg = ramp[input.direction][input.fiat];
  const rateText = ramp.rates[input.fiat];
  if (!cfg || !rateText) throw new Error(`No ${input.fiat} on the ${input.chain ?? 'solana'} ramp`);
  const rate = dec(rateText);
  const fixed = dec(cfg.fee_fixed);
  const percent = dec(cfg.fee_percent);
  const amount = dec(input.amount);
  if (rate <= 0n) throw new Error(`No rate for ${input.fiat}`);

  let fiat: bigint;
  let crypto: bigint;
  let fee: bigint;
  if (input.direction === 'onramp') {
    if (input.denomination === 'fiat') {
      fiat = round(amount, FIAT, 'down');
      fee = feeOn(fiat, fixed, percent);
      crypto = fiat > fee ? round(div(fiat - fee, rate), CRYPTO, 'down') : 0n;
    } else {
      crypto = round(amount, CRYPTO, 'down');
      // fiat - fee(fiat) >= crypto * rate, solved for fiat and then walked up a cent at a time past the rounding.
      const target = mul(crypto, rate);
      fiat = round(div(mul(target + fixed, HUNDRED), HUNDRED - percent), FIAT, 'up');
      for (let i = 0; i < 100 && fiat - feeOn(fiat, fixed, percent) < target; i++) fiat += ulp(FIAT);
      fee = feeOn(fiat, fixed, percent);
    }
  } else if (input.denomination === 'crypto') {
    crypto = round(amount, CRYPTO, 'down');
    const gross = mul(crypto, rate);
    fee = feeOn(gross, fixed, percent);
    fiat = gross > fee ? round(gross - fee, FIAT, 'down') : 0n;
  } else {
    fiat = round(amount, FIAT, 'down');
    // crypto * rate - fee(crypto * rate) >= fiat, solved for crypto and walked up a unit at a time.
    const gross = div(mul(fiat + fixed, HUNDRED), HUNDRED - percent);
    crypto = round(div(gross, rate), CRYPTO, 'up');
    const paid = (u: bigint) => {
      const g = mul(u, rate);
      return round(g - feeOn(g, fixed, percent), FIAT, 'down');
    };
    for (let i = 0; i < 1000 && paid(crypto) < fiat; i++) crypto += ulp(CRYPTO);
    fee = feeOn(mul(crypto, rate), fixed, percent);
  }

  const min = dec(cfg.min);
  const max = dec(cfg.max);
  const limits = { min: fmt(min, FIAT), max: fmt(max, FIAT) };
  if (fiat < min || crypto <= 0n) throw new QuoteError({ code: 'too_small', ...limits });
  if (fiat > max) throw new QuoteError({ code: 'too_large', ...limits });

  return {
    direction: input.direction,
    fiat: input.fiat,
    fiatAmount: fmt(fiat, FIAT),
    cryptoAmount: fmt(crypto, CRYPTO),
    feeFiat: fmt(fee, FIAT),
    rate: rateText,
    ...limits,
  };
}
