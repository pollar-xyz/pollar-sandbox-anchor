import { NextResponse } from 'next/server';
import { authenticateClient, rampErrorResponse, readJson } from '@/lib/ramp/http';
import { ledgerFor } from '@/lib/ramp/ledgers';
import { getLiquidity, quote } from '@/lib/ramp/orders';
import { getSettings } from '@/lib/settings';

export const dynamic = 'force-dynamic';

/**
 * Prices an order without creating it. `available` is what an on-ramp could take right now; null when the sandbox
 * mints what it pays (Hedera) or on an off-ramp.
 */
export async function POST(request: Request) {
  const client = authenticateClient(request);
  if (client instanceof NextResponse) return client;
  try {
    const body = await readJson(request);
    const q = quote(await getSettings(), {
      chain: body.chain,
      asset: body.asset,
      direction: body.direction,
      fiat: body.fiat,
      amount: body.amount,
      denomination: body.denomination,
    });
    const limited = q.direction === 'onramp' && ledgerFor(q.pair.chain).finiteLiquidity;
    const available = limited ? (await getLiquidity(q.pair.chain)).free : null;
    return NextResponse.json({
      direction: q.direction,
      chain: q.pair.chain,
      fiat: { code: q.fiat, amount: q.fiatAmount },
      crypto: { asset: q.pair.asset, amount: q.cryptoAmount },
      usdc: q.pair.asset === 'USDC' ? { amount: q.cryptoAmount } : null,
      fee: { amount: q.feeFiat, currency: q.fiat },
      rate: q.rate,
      limits: { min: q.min, max: q.max },
      available,
    });
  } catch (err) {
    return rampErrorResponse(err);
  }
}
