import type { Settings } from '../settings';
import { RAMP_FIATS, type RampFiat } from './fiat';

// What the REST ramp settles in: one crypto asset per chain. Pure data, so pages and tests can import it without
// pulling in a chain SDK.

export const RAMP_CHAINS = ['solana', 'hedera'] as const;
export type RampChain = (typeof RAMP_CHAINS)[number];
export type RampAsset = 'USDC' | 'USDT';

export interface RampPair {
  chain: RampChain;
  asset: RampAsset;
  network: 'devnet' | 'testnet';
  /** "Solana devnet", "Hedera testnet". */
  label: string;
  fiats: readonly RampFiat[];
  /** What a wallet on this chain looks like, for error messages. */
  walletHint: string;
  explorerTx: (id: string) => string;
  explorerAddress: (address: string) => string;
}

export const RAMP_PAIRS: Record<RampChain, RampPair> = {
  solana: {
    chain: 'solana',
    asset: 'USDC',
    network: 'devnet',
    label: 'Solana devnet',
    fiats: RAMP_FIATS,
    walletHint: 'a Solana wallet address',
    explorerTx: (id) => `https://explorer.solana.com/tx/${id}?cluster=devnet`,
    explorerAddress: (address) => `https://explorer.solana.com/address/${address}?cluster=devnet`,
  },
  hedera: {
    chain: 'hedera',
    asset: 'USDT',
    network: 'testnet',
    label: 'Hedera testnet',
    fiats: ['BOB', 'USD'],
    walletHint: 'a Hedera account id (0.0.N)',
    // HashScan reads transaction ids in the mirror node's `0.0.X-seconds-nanos` form.
    explorerTx: (id) => `https://hashscan.io/testnet/transactionsById/${id.replace(/@(\d+)\.(\d+)$/, '-$1-$2')}`,
    explorerAddress: (address) => `https://hashscan.io/testnet/account/${address}`,
  },
};

export function isRampChain(value: unknown): value is RampChain {
  return typeof value === 'string' && (RAMP_CHAINS as readonly string[]).includes(value);
}

/**
 * The pair a request names. Both fields are optional and default to Solana USDC, the only pair before Hedera, so a
 * client that sends neither keeps working. Null when they name a pair the ramp does not have.
 */
export function pairOf(chain: unknown, asset: unknown): RampPair | null {
  const name = chain === undefined || chain === null ? 'solana' : chain;
  if (!isRampChain(name)) return null;
  const pair = RAMP_PAIRS[name];
  if (asset !== undefined && asset !== null && asset !== pair.asset) return null;
  return pair;
}

export interface RampLimits {
  min: string;
  max: string;
  fee_fixed: string;
  fee_percent: string;
}

export interface RampConfig {
  rates: Partial<Record<RampFiat, string>>;
  onramp: Partial<Record<RampFiat, RampLimits>>;
  offramp: Partial<Record<RampFiat, RampLimits>>;
  /** What one wallet may buy per UTC day, in the pair's asset. */
  dailyOnramp: string;
}

export function rampConfig(settings: Settings, chain: RampChain): RampConfig {
  if (chain === 'hedera') {
    const { rates, onramp, offramp, daily_onramp_usdt } = settings.hedera_ramp;
    return { rates, onramp, offramp, dailyOnramp: daily_onramp_usdt };
  }
  const { rates, onramp, offramp, daily_onramp_usdc } = settings.solana_ramp;
  return { rates, onramp, offramp, dailyOnramp: daily_onramp_usdc };
}
