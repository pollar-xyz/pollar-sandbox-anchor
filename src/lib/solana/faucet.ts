import type { FaucetDrip } from '@prisma/client';
import { db } from '../db';
import { env } from '../env';
import { requireSolanaAccount } from '.';

const DRIPS_URL = 'https://api.circle.com/v1/faucet/drips';
/** Circle's public faucet gives an address 20 USDC every 2 hours; the API is not asked more often than that. */
export const DRIP_COOLDOWN_MS = 2 * 60 * 60_000;
/**
 * Circle's API keeps its own, longer window (drips land about every 4 h 50 min) and answers 429 inside it. A 429
 * waits its Retry-After, or an hour, before the next attempt.
 */
export const RATE_LIMITED_WAIT_MS = 60 * 60_000;
export const PUBLIC_FAUCET_URL = 'https://faucet.circle.com';
export const SOL_FAUCET_URL = 'https://faucet.solana.com';

export function circleFaucetEnabled(): boolean {
  return env().CIRCLE_API_KEY.trim().length > 0;
}

export async function lastDrip(): Promise<FaucetDrip | null> {
  return db().faucetDrip.findFirst({ orderBy: { created_at: 'desc' } });
}

export type DripResult = { ok: true } | { ok: false; reason: string; nextAvailableAt?: Date };

/** Asks Circle for devnet USDC to the Solana wallet. Every attempt is recorded, and one runs per cooldown at most. */
export async function requestDrip(actor: string): Promise<DripResult> {
  if (!circleFaucetEnabled()) return { ok: false, reason: 'CIRCLE_API_KEY is not set' };
  const account = await requireSolanaAccount();
  const [lastRequested, lastLimited] = await Promise.all(
    (['requested', 'rate_limited'] as const).map((status) =>
      db().faucetDrip.findFirst({ where: { account_id: account.id, status }, orderBy: { created_at: 'desc' } }),
    ),
  );
  const nextAvailableAt = latest(
    lastRequested ? new Date(lastRequested.created_at.getTime() + DRIP_COOLDOWN_MS) : null,
    lastLimited?.next_attempt_at ?? null,
  );
  if (nextAvailableAt && nextAvailableAt > new Date()) return { ok: false, reason: 'cooldown', nextAvailableAt };

  let error: string | null = null;
  let retryAfterMs: number | null = null;
  try {
    const res = await fetch(DRIPS_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${env().CIRCLE_API_KEY.trim()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ address: account.public_key, blockchain: 'SOL-DEVNET', usdc: true }),
      signal: AbortSignal.timeout(20_000),
    });
    if (res.status === 429) retryAfterMs = retryAfter(res.headers.get('retry-after')) ?? RATE_LIMITED_WAIT_MS;
    if (!res.ok) error = `Circle answered ${res.status}: ${(await res.text()).slice(0, 300)}`;
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
  }
  if (retryAfterMs !== null) {
    const next = new Date(Date.now() + retryAfterMs);
    await db().faucetDrip.create({
      data: { account_id: account.id, status: 'rate_limited', actor, error, next_attempt_at: next },
    });
    return { ok: false, reason: 'cooldown', nextAvailableAt: next };
  }
  await db().faucetDrip.create({
    data: { account_id: account.id, status: error ? 'failed' : 'requested', actor, error },
  });
  return error ? { ok: false, reason: error } : { ok: true };
}

function latest(a: Date | null, b: Date | null): Date | null {
  if (!a) return b;
  if (!b) return a;
  return a > b ? a : b;
}

/** Retry-After in seconds or as an HTTP date; null when absent or unreadable. */
export function retryAfter(header: string | null): number | null {
  if (!header) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const date = Date.parse(header);
  return Number.isNaN(date) ? null : Math.max(0, date - Date.now());
}
