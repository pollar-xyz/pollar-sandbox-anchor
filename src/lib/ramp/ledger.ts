import type { RampPair } from './pairs';

// The chain side of the REST ramp. `orders.ts` keeps the state machine and calls one of these for anything that
// touches a chain: checking a wallet, paying, and reading what a payment became.

export type PaymentState = 'confirmed' | 'failed' | 'unknown';

/**
 * A payment signed and not sent. `id` (a Solana signature, a Hedera transaction id) is known before `send`, so the
 * caller records it first and a crash leaves an id to look up instead of a payment nobody knows about.
 */
export interface SignedPayment {
  id: string;
  /** The last moment it can land at, in the chain's own unit: a block height on Solana, epoch seconds on Hedera. */
  validUntil: bigint;
  send(): Promise<void>;
}

/** `send` refused for certain: the payment never reached the chain, so the order can fail without paying twice. */
export class PaymentRejectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PaymentRejectedError';
  }
}

/** A payment into the sandbox's account, from a chain watcher. */
export interface IncomingPayment {
  chain: RampPair['chain'];
  id: string;
  /** Who sent it, where a refund goes; null when the transaction does not show one. */
  from: string | null;
  units: bigint;
  memo: string | null;
}

export interface LedgerBalances {
  address: string;
  /** The native coin that pays fees (SOL, HBAR), formatted. */
  native: string;
  /** The pair's asset held by the account, base units. */
  units: bigint;
}

export interface Ledger {
  readonly pair: RampPair;
  /**
   * True when on-ramps are bounded by the balance (Solana: USDC comes from faucets). False when the sandbox issues
   * the asset and mints what it pays (Hedera).
   */
  readonly finiteLiquidity: boolean;
  /** The canonical form of a user's wallet, or null when `value` is not one. */
  parseWallet(value: unknown): string | null;
  /** Throws a RampError when the wallet cannot receive the pair's asset. */
  assertCanReceive(wallet: string): Promise<void>;
  /** Throws a RampError `not_ready` when the sandbox cannot pay or receive on this chain yet. */
  assertReady(): Promise<void>;
  /** The asset's identifier on the chain (a mint, a token id), null while it does not exist. */
  token(): Promise<string | null>;
  /** Where off-ramps pay: the sandbox's account on this chain, null while it has none. Read from the database. */
  address(): Promise<string | null>;
  /** Null while the sandbox has no account on this chain. */
  balances(): Promise<LedgerBalances | null>;
  signPayment(to: string, units: bigint): Promise<SignedPayment>;
  paymentState(id: string): Promise<{ state: PaymentState; error?: string }>;
  /** True once a payment valid until `validUntil` can no longer land. */
  expired(validUntil: bigint): Promise<boolean>;
  /** Waits for a payment just sent until it confirms, fails or expires. */
  confirm(payment: SignedPayment): Promise<PaymentState>;
}
