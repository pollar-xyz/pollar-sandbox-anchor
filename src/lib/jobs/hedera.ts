import { db } from '../db';
import { incomingToken, isReady, resolveAccount, transfersSince } from '../hedera';
import { handleIncoming, reconcilePayments } from '../ramp/orders';
import { type HeldLock, tryAdvisoryLock } from './lock';
import { sweepRamp } from './ramp';

const LOCK_KEY = 1_340_142;
const LOCK_RETRY_MS = 60_000;
const TICK_MS = 5_000;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref());

export function hederaCursorKey(accountId: string, tokenId: string): string {
  return `hedera-usdt:${accountId}:${tokenId}`;
}

/** Reads the transfers into the treasury since the saved consensus timestamp and hands USDT ones to the off-ramps. */
export async function scanIncoming(): Promise<number> {
  const account = await resolveAccount();
  if (!isReady(account)) return 0;
  const key = hederaCursorKey(account.account_id, account.token_id);
  const saved = await db().streamCursor.findUnique({ where: { key } });
  const transactions = await transfersSince(account.account_id, saved?.cursor ?? null);
  for (const tx of transactions) {
    const payment = incomingToken(tx, account.account_id, account.token_id);
    if (payment) {
      const order = await handleIncoming(payment);
      if (order) console.info(`[hedera] payment ${payment.id} -> order ${order.id}`);
    }
    // The cursor only moves past a transaction once it is handled.
    const cursor = tx.consensus_timestamp;
    await db().streamCursor.upsert({ where: { key }, create: { key, cursor }, update: { cursor } });
  }
  return transactions.length;
}

async function runWhileHeld(lock: HeldLock): Promise<void> {
  let lockLost = false;
  void lock.lost.then(() => (lockLost = true));
  while (!lockLost) {
    const steps: Array<[string, () => Promise<unknown>]> = [
      ['scan', scanIncoming],
      ['payments', () => reconcilePayments('hedera')],
      ['sweep', () => sweepRamp('hedera')],
    ];
    for (const [name, step] of steps) await step().catch((err) => console.error(`[hedera] ${name} failed`, err));
    await Promise.race([sleep(TICK_MS), lock.lost]);
  }
}

/**
 * The Hedera side of the ramp: incoming off-ramp payments, on-ramp payments in flight and expiry. Only the process
 * holding the advisory lock runs it, so a payment is never sent or read twice by two processes.
 */
export async function runHederaJobs(): Promise<never> {
  for (;;) {
    let lock: HeldLock | null = null;
    try {
      lock = await tryAdvisoryLock(LOCK_KEY);
    } catch (err) {
      console.error('[hedera] could not take the advisory lock', err);
    }
    if (!lock) {
      await sleep(LOCK_RETRY_MS);
      continue;
    }
    console.info('[hedera] advisory lock acquired');
    await runWhileHeld(lock);
    console.warn('[hedera] advisory lock lost');
    await lock.release();
    await sleep(5_000);
  }
}
