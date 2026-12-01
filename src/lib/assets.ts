import { AccountRole } from '@prisma/client';
import { Asset } from '@stellar/stellar-sdk';
import { listActiveAccounts, requireActiveAccount } from './accounts';
import { env } from './env';

export const FIAT_CODES = ['ARS', 'PEN', 'COP', 'BOB'] as const;
export type FiatCode = (typeof FIAT_CODES)[number];

export function isFiatCode(code: string): code is FiatCode {
  return (FIAT_CODES as readonly string[]).includes(code);
}

export const ISSUER_ROLE: Record<FiatCode, AccountRole> = {
  ARS: AccountRole.ISSUER_ARS,
  PEN: AccountRole.ISSUER_PEN,
  COP: AccountRole.ISSUER_COP,
  BOB: AccountRole.ISSUER_BOB,
};

export interface FiatMeta {
  name: string;
  country: 'AR' | 'PE' | 'CO' | 'BO';
  symbol: string;
  bankField: string;
  /** Digits a destination bank account must have. Colombia has no fixed-length interbank number. */
  bankDigits: { min: number; max: number };
  bankName: string;
  alias: string;
  timeZone: string;
}

export const FIAT_META: Record<FiatCode, FiatMeta> = {
  ARS: {
    name: 'Peso Digital Sandbox',
    country: 'AR',
    symbol: '$',
    bankField: 'CBU',
    bankDigits: { min: 22, max: 22 },
    bankName: 'Banco Sandbox',
    alias: 'ARS.SANDBOX.POLLAR',
    timeZone: 'America/Argentina/Buenos_Aires',
  },
  PEN: {
    name: 'Sol Digital Sandbox',
    country: 'PE',
    symbol: 'S/',
    bankField: 'CCI',
    bankDigits: { min: 20, max: 20 },
    bankName: 'Banco Sandbox',
    alias: 'PEN.SANDBOX.POLLAR',
    timeZone: 'America/Lima',
  },
  COP: {
    name: 'Peso COP Sandbox',
    country: 'CO',
    symbol: '$',
    bankField: 'Número de cuenta',
    bankDigits: { min: 10, max: 16 },
    bankName: 'Banco Sandbox',
    alias: 'COP.SANDBOX.POLLAR',
    timeZone: 'America/Bogota',
  },
  BOB: {
    name: 'Boliviano Sandbox',
    country: 'BO',
    symbol: 'Bs',
    bankField: 'Número de cuenta',
    bankDigits: { min: 8, max: 15 },
    bankName: 'Banco Sandbox',
    alias: 'BOB.SANDBOX.POLLAR',
    timeZone: 'America/La_Paz',
  },
};

export async function fiatAsset(code: FiatCode): Promise<Asset> {
  const issuer = await requireActiveAccount(ISSUER_ROLE[code]);
  return new Asset(code, issuer.public_key);
}

/** The fiat codes whose issuer exists: a code added to FIAT_CODES is served once a bootstrap created its issuer. */
export async function activeFiatCodes(): Promise<FiatCode[]> {
  const issuers = await listActiveAccounts();
  const roles = new Set(issuers.map((a) => a.role));
  return FIAT_CODES.filter((code) => roles.has(ISSUER_ROLE[code]));
}

export function usdcAsset(): Asset {
  return new Asset('USDC', env().USDC_ISSUER);
}
