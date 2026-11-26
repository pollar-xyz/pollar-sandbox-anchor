import type { FaucetDrip } from '@prisma/client';
import { db } from '../db';
import { env } from '../env';
import { requireSolanaAccount } from '.';

const DRIPS_URL = 'https://api.circle.com/v1/faucet/drips';
/** Circle's public faucet gives an address 20 USDC every 2 hours; the API is not asked more often than that. */
export const DRIP_COOLDOWN_MS = 2 * 60 * 60_000;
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
  const last = await db().faucetDrip.findFirst({
    where: { account_id: account.id, status: 'requested' },
    orderBy: { created_at: 'desc' },
  });
  const nextAvailableAt = last ? new Date(last.created_at.getTime() + DRIP_COOLDOWN_MS) : null;
  if (nextAvailableAt && nextAvailableAt > new Date()) return { ok: false, reason: 'cooldown', nextAvailableAt };

  let error: string | null = null;
  try {
    const res = await fetch(DRIPS_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${env().CIRCLE_API_KEY.trim()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ address: account.public_key, blockchain: 'SOL-DEVNET', usdc: true }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) error = `Circle answered ${res.status}: ${(await res.text()).slice(0, 300)}`;
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
  }
  await db().faucetDrip.create({
    data: { account_id: account.id, status: error ? 'failed' : 'requested', actor, error },
  });
  return error ? { ok: false, reason: error } : { ok: true };
}
