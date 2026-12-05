import { z } from 'zod';
import { db } from './db';

const limits = z.object({ min: z.string(), max: z.string(), fee_fixed: z.string(), fee_percent: z.string() });
const perAsset = z.object({ deposit: limits, withdraw: limits });

const schemas = {
  /** Same fees and limits as the real anchor publishes in /info. */
  fees: z.object({ ARS: perAsset, PEN: perAsset, COP: perAsset, BOB: perAsset }),
  /** Units of each asset per 1 USDC, used for DEX offers. */
  rates: z.object({
    ARS: z.string(),
    PEN: z.string(),
    COP: z.string(),
    BOB: z.string(),
    XLM: z.string(),
    spread_bps: z.number().int().min(0),
  }),
  /** What one account may deposit per asset and UTC day (F8). Withdrawals take tokens back and do not count. */
  account_limits: z.object({
    ARS: z.object({ daily: z.string() }),
    PEN: z.object({ daily: z.string() }),
    COP: z.object({ daily: z.string() }),
    BOB: z.object({ daily: z.string() }),
  }),
  /** 0 disables it; otherwise a deposit is marked received this many seconds after the ticket is shown. */
  auto_receive_seconds: z.number().int().min(0),
  /** Minutes a transaction may wait for the user before it expires. */
  expire_minutes: z.number().int().min(1),
  usdc_alert_threshold: z.string(),
  /** Most USDC one DEX offer may sell. Bounds what the free fiat tokens can take out between republishes. */
  max_usdc_per_offer: z.string(),
  /**
   * REST ramp on Solana devnet: fiat per USDC, limits and fees in fiat per direction, and the USDC one wallet may buy
   * per UTC day across every fiat. Only buys count: a sale brings USDC in.
   */
  solana_ramp: z.object({
    rates: rampFiats(z.string()),
    onramp: rampFiats(limits),
    offramp: rampFiats(limits),
    daily_onramp_usdc: z.string(),
  }),
  /** Free USDC (balance minus open on-ramps) on the Solana wallet below which the admin warns and the faucet job asks Circle. */
  solana_usdc_alert_threshold: z.string(),
  /**
   * USDC moved from the Stellar liquidity wallet to the Solana wallet by CCTP. `stellar_keep` always stays on Stellar
   * for the DEX. The job moves `auto_amount` whenever the Solana wallet's free USDC is under `auto_below`; 0 turns it off.
   */
  solana_bridge: z.object({
    max_per_transfer: z.string(),
    stellar_keep: z.string(),
    auto_amount: z.string(),
    auto_below: z.string(),
  }),
  /**
   * REST ramp on Hedera testnet, against the sandbox's own USDT: same shape as `solana_ramp` for BOB and USD. A buy
   * that finds the treasury short mints `mint_batch` USDT (or what the order needs, if more).
   */
  hedera_ramp: z.object({
    rates: hederaFiats(z.string()),
    onramp: hederaFiats(limits),
    offramp: hederaFiats(limits),
    daily_onramp_usdt: z.string(),
    mint_batch: z.string(),
  }),
  /** HBAR on the Hedera account below which the admin warns. Every payment and mint is paid in HBAR. */
  hedera_hbar_alert_threshold: z.string(),
};

function rampFiats<T extends z.ZodType>(item: T) {
  return z.object({ ARS: item, PEN: item, COP: item, BOB: item, USD: item });
}

function hederaFiats<T extends z.ZodType>(item: T) {
  return z.object({ BOB: item, USD: item });
}

export type Settings = { [K in keyof typeof schemas]: z.infer<(typeof schemas)[K]> };
export type SettingKey = keyof Settings;

export const DEFAULT_SETTINGS: Settings = {
  fees: {
    // A deposit mints free tokens that can buy the anchor's USDC on the DEX, so it stops at about 5 USD. A withdrawal
    // takes tokens back, so it goes up to about 100.
    ARS: {
      deposit: { min: '1450', max: '7250', fee_fixed: '145', fee_percent: '1' },
      withdraw: { min: '1450', max: '145000', fee_fixed: '145', fee_percent: '2' },
    },
    PEN: {
      deposit: { min: '3.7', max: '18.5', fee_fixed: '0.37', fee_percent: '1' },
      withdraw: { min: '3.7', max: '370', fee_fixed: '0.37', fee_percent: '2' },
    },
    COP: {
      deposit: { min: '4000', max: '20000', fee_fixed: '400', fee_percent: '1' },
      withdraw: { min: '4000', max: '400000', fee_fixed: '400', fee_percent: '2' },
    },
    BOB: {
      deposit: { min: '6.96', max: '34.8', fee_fixed: '0.7', fee_percent: '1' },
      withdraw: { min: '6.96', max: '696', fee_fixed: '0.7', fee_percent: '2' },
    },
  },
  rates: { ARS: '1450', PEN: '3.7', COP: '4000', BOB: '6.96', XLM: '4', spread_bps: 100 },
  account_limits: { ARS: { daily: '29000' }, PEN: { daily: '74' }, COP: { daily: '80000' }, BOB: { daily: '139.2' } },
  auto_receive_seconds: 0,
  expire_minutes: 60,
  usdc_alert_threshold: '200',
  max_usdc_per_offer: '20',
  solana_ramp: {
    rates: { ARS: '1450', PEN: '3.7', COP: '4000', BOB: '6.96', USD: '1' },
    // A buy takes at most 5 USDC of the faucet's 20 every 2 hours; a sale brings USDC in, so it goes up to 100.
    onramp: {
      ARS: { min: '1450', max: '7250', fee_fixed: '145', fee_percent: '1' },
      PEN: { min: '3.7', max: '18.5', fee_fixed: '0.37', fee_percent: '1' },
      COP: { min: '4000', max: '20000', fee_fixed: '400', fee_percent: '1' },
      BOB: { min: '6.96', max: '34.8', fee_fixed: '0.7', fee_percent: '1' },
      USD: { min: '1', max: '5', fee_fixed: '0.1', fee_percent: '1' },
    },
    offramp: {
      ARS: { min: '1450', max: '145000', fee_fixed: '145', fee_percent: '2' },
      PEN: { min: '3.7', max: '370', fee_fixed: '0.37', fee_percent: '2' },
      COP: { min: '4000', max: '400000', fee_fixed: '400', fee_percent: '2' },
      BOB: { min: '6.96', max: '696', fee_fixed: '0.7', fee_percent: '2' },
      USD: { min: '1', max: '100', fee_fixed: '0.1', fee_percent: '2' },
    },
    daily_onramp_usdc: '20',
  },
  solana_usdc_alert_threshold: '40',
  solana_bridge: { max_per_transfer: '500', stellar_keep: '200', auto_amount: '0', auto_below: '100' },
  hedera_ramp: {
    rates: { BOB: '6.96', USD: '1' },
    // The sandbox mints what it pays, so a buy goes up to 10 USD instead of Solana's faucet-bound 5.
    onramp: {
      BOB: { min: '6.96', max: '69.6', fee_fixed: '0.7', fee_percent: '1' },
      USD: { min: '1', max: '10', fee_fixed: '0.1', fee_percent: '1' },
    },
    offramp: {
      BOB: { min: '6.96', max: '696', fee_fixed: '0.7', fee_percent: '2' },
      USD: { min: '1', max: '100', fee_fixed: '0.1', fee_percent: '2' },
    },
    daily_onramp_usdt: '50',
    mint_batch: '1000',
  },
  hedera_hbar_alert_threshold: '20',
};

export async function getSettings(): Promise<Settings> {
  const rows = await db().setting.findMany();
  const merged = { ...DEFAULT_SETTINGS } as Record<string, unknown>;
  for (const row of rows) {
    const key = row.key as SettingKey;
    const schema = schemas[key];
    const parsed = schema?.safeParse(withDefaults(DEFAULT_SETTINGS[key], row.value));
    if (parsed?.success) merged[row.key] = parsed.data;
  }
  return merged as Settings;
}

/**
 * A row saved before an asset existed lacks that asset's entry, at whatever depth (solana_ramp keeps its currencies
 * one level down); the default fills it in instead of the whole row failing validation and every saved value
 * falling back to its default.
 */
/** A saved row with the defaults of anything it lacks. Exported for tests. */
export function mergeSaved(key: SettingKey, value: unknown): unknown {
  return withDefaults(DEFAULT_SETTINGS[key], value);
}

function withDefaults(fallback: unknown, value: unknown): unknown {
  if (!isRecord(fallback) || !isRecord(value)) return value;
  const merged: Record<string, unknown> = { ...fallback };
  for (const [key, item] of Object.entries(value)) merged[key] = withDefaults(fallback[key], item);
  return merged;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export async function setSetting<K extends SettingKey>(key: K, value: Settings[K], updatedBy: string): Promise<void> {
  const data = schemas[key].parse(value);
  await db().setting.upsert({
    where: { key },
    create: { key, value: data, updated_by: updatedBy },
    update: { value: data, updated_by: updatedBy },
  });
}
