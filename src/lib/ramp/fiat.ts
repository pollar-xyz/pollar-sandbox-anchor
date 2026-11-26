import { FIAT_META } from '../assets';

/** Fiat the Solana ramp prices against USDC. ARS, PEN and COP mirror the SEP-24 assets; USD is the generic one. */
export const RAMP_FIATS = ['ARS', 'PEN', 'COP', 'USD'] as const;
export type RampFiat = (typeof RAMP_FIATS)[number];

export function isRampFiat(code: unknown): code is RampFiat {
  return typeof code === 'string' && (RAMP_FIATS as readonly string[]).includes(code);
}

export interface RampFiatMeta {
  country: 'AR' | 'PE' | 'CO' | 'US';
  symbol: string;
  bankField: string;
  bankDigits: { min: number; max: number };
  bankName: string;
  alias: string;
}

export const RAMP_FIAT_META: Record<RampFiat, RampFiatMeta> = {
  ARS: pick('ARS'),
  PEN: pick('PEN'),
  COP: pick('COP'),
  USD: {
    country: 'US',
    symbol: 'US$',
    bankField: 'Account number',
    bankDigits: { min: 6, max: 17 },
    bankName: 'Sandbox Bank',
    alias: 'USD.SANDBOX.POLLAR',
  },
};

function pick(code: 'ARS' | 'PEN' | 'COP'): RampFiatMeta {
  const { country, symbol, bankField, bankDigits, bankName, alias } = FIAT_META[code];
  return { country, symbol, bankField, bankDigits, bankName, alias };
}
