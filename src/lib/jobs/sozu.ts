import { AccountRole } from '@prisma/client';
import { listActiveAccounts } from '../accounts';
import { db } from '../db';
import { claimSozuUsdc, getLiquidityStatus, publishOffers } from '../liquidity';
import { type HeldLock, tryAdvisoryLock } from './lock';

const LOCK_KEY = 1_340_142;
const LOCK_RETRY_MS = 60_000;
const TICK_MS = 10 * 60_000;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref());

/**
 * Claims testnet USDC from Sozu for the first liquidity wallet when the USDC on the DEX is under
 * usdc_alert_threshold and Sozu's cooldown has passed, then republishes that wallet's offers so the USDC is sold.
 * Always the same wallet: rotating wallets to skip the cooldown is what Sozu asked us not to do.
 */
export async function claimIfLow(): Promise<void> {
  const [wallet] = await listActiveAccounts(AccountRole.LIQUIDITY);
  if (!wallet) return;
  const last = await db().sozuClaim.findFirst({ where: { account_id: wallet.id }, orderBy: { created_at: 'desc' } });
  if (last?.next_available_at && last.next_available_at > new Date()) return;
  const status = await getLiquidityStatus();
  if (!status.usdcBelowThreshold) return;
  const claim = await claimSozuUsdc(wallet.id);
  if (!claim.ok) {
    if (claim.reason !== 'cooldown') console.warn(`[sozu] claim refused: ${claim.reason}`);
    return;
  }
  console.info(`[sozu] claimed ${claim.amount} USDC for ${wallet.public_key}`);
  await publishOffers(wallet.id);
}

async function runWhileHeld(lock: HeldLock): Promise<void> {
  let lockLost = false;
  void lock.lost.then(() => (lockLost = true));
  while (!lockLost) {
    await claimIfLow().catch((err) => console.error('[sozu] claim pass failed', err));
    await Promise.race([sleep(TICK_MS), lock.lost]);
  }
}

/** Runs `claimIfLow` every 10 minutes in the one process holding the advisory lock. */
export async function runSozuJob(): Promise<never> {
  for (;;) {
    let lock: HeldLock | null = null;
    try {
      lock = await tryAdvisoryLock(LOCK_KEY);
    } catch (err) {
      console.error('[sozu] could not take the advisory lock', err);
    }
    if (!lock) {
      await sleep(LOCK_RETRY_MS);
      continue;
    }
    await runWhileHeld(lock);
    await lock.release();
    await sleep(5_000);
  }
}
