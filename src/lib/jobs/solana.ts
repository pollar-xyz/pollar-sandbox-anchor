import { PublicKey } from '@solana/web3.js';
import { db } from '../db';
import { env } from '../env';
import { advanceTransfers, autoBridge } from '../cctp/transfers';
import { dec } from '../ramp/decimal';
import {
  expireOrders,
  getLiquidity,
  handleIncoming,
  onrampsAwaitingTransfer,
  markReceived,
  RampError,
  reconcilePayments,
} from '../ramp/orders';
import { getSettings } from '../settings';
import { getSolanaAccount, incomingUsdc, parsedTransaction, signaturesSince, usdcAccountOf } from '../solana';
import { circleFaucetEnabled, requestDrip } from '../solana/faucet';
import { type HeldLock, tryAdvisoryLock } from './lock';

const LOCK_KEY = 1_340_141;
const LOCK_RETRY_MS = 60_000;
const TICK_MS = 5_000;
const FAUCET_EVERY_MS = 10 * 60_000;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref());

export function solanaCursorKey(tokenAccount: string): string {
  return `solana-usdc:${tokenAccount}`;
}

/** Reads the payments into the wallet's USDC account since the saved cursor and hands each to the off-ramps. */
export async function scanIncoming(): Promise<number> {
  const account = await getSolanaAccount();
  if (!account) return 0;
  const owner = account.public_key;
  const tokenAccount = usdcAccountOf(new PublicKey(owner));
  const key = solanaCursorKey(tokenAccount.toBase58());
  const saved = await db().streamCursor.findUnique({ where: { key } });
  const signatures = await signaturesSince(tokenAccount, saved?.cursor ?? null);
  for (const signature of signatures) {
    const tx = await parsedTransaction(signature);
    const payment = tx ? incomingUsdc(tx, owner, env().SOLANA_USDC_MINT) : null;
    if (payment) {
      const order = await handleIncoming(payment);
      if (order) console.info(`[solana] payment ${signature} -> order ${order.id}`);
    }
    // The cursor only moves past a signature once it is handled.
    await db().streamCursor.upsert({ where: { key }, create: { key, cursor: signature }, update: { cursor: signature } });
  }
  return signatures.length;
}

/** Expires stale orders and, with auto-receive on, confirms the transfer of on-ramps that waited long enough. */
async function sweep(): Promise<void> {
  await expireOrders();
  const { auto_receive_seconds: seconds } = await getSettings();
  if (seconds <= 0) return;
  for (const id of await onrampsAwaitingTransfer(seconds)) {
    await markReceived(id, 'system').catch((err) => {
      if (!(err instanceof RampError)) throw err;
    });
  }
}

/** Asks Circle for USDC when the free balance is under the threshold. `requestDrip` keeps its own cooldown. */
async function refill(): Promise<void> {
  if (!circleFaucetEnabled()) return;
  const [liquidity, settings] = await Promise.all([getLiquidity(), getSettings()]);
  if (!liquidity.address || dec(liquidity.free) >= dec(settings.solana_usdc_alert_threshold)) return;
  const result = await requestDrip('system');
  if (result.ok) console.info('[solana] asked Circle for devnet USDC');
  else if (result.reason !== 'cooldown') console.warn(`[solana] faucet request failed: ${result.reason}`);
}

async function runWhileHeld(lock: HeldLock): Promise<void> {
  let lockLost = false;
  void lock.lost.then(() => (lockLost = true));
  let lastRefill = 0;
  while (!lockLost) {
    const steps: Array<[string, () => Promise<unknown>]> = [
      ['scan', scanIncoming],
      ['payments', reconcilePayments],
      ['sweep', sweep],
      ['cctp', advanceTransfers],
    ];
    for (const [name, step] of steps) await step().catch((err) => console.error(`[solana] ${name} failed`, err));
    if (Date.now() - lastRefill > FAUCET_EVERY_MS) {
      lastRefill = Date.now();
      await refill().catch((err) => console.error('[solana] refill failed', err));
      await autoBridge().catch((err) => console.error('[solana] auto bridge failed', err));
    }
    await Promise.race([sleep(TICK_MS), lock.lost]);
  }
}

/**
 * The Solana side of the ramp: incoming off-ramp payments, on-ramp payments in flight, expiry and the faucet. Only
 * the process holding the advisory lock runs it, so a payment is never sent or read twice by two processes.
 */
export async function runSolanaJobs(): Promise<never> {
  for (;;) {
    let lock: HeldLock | null = null;
    try {
      lock = await tryAdvisoryLock(LOCK_KEY);
    } catch (err) {
      console.error('[solana] could not take the advisory lock', err);
    }
    if (!lock) {
      await sleep(LOCK_RETRY_MS);
      continue;
    }
    console.info('[solana] advisory lock acquired');
    await runWhileHeld(lock);
    console.warn('[solana] advisory lock lost');
    await lock.release();
    await sleep(5_000);
  }
}
