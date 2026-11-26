import { NextResponse } from 'next/server';
import { authenticateClient, rampErrorResponse, readJson } from '@/lib/ramp/http';
import { getLiquidity, quote } from '@/lib/ramp/orders';
import { getSettings } from '@/lib/settings';

export const dynamic = 'force-dynamic';

/** Prices an order without creating it. `available` is the USDC an on-ramp could take right now. */
export async function POST(request: Request) {
  const client = authenticateClient(request);
  if (client instanceof NextResponse) return client;
  try {
    const body = await readJson(request);
    const q = quote(await getSettings(), {
      direction: body.direction,
      fiat: body.fiat,
      amount: body.amount,
      denomination: body.denomination,
    });
    const available = q.direction === 'onramp' ? (await getLiquidity()).free : null;
    return NextResponse.json({
      direction: q.direction,
      fiat: { code: q.fiat, amount: q.fiatAmount },
      usdc: { amount: q.usdcAmount },
      fee: { amount: q.feeFiat, currency: q.fiat },
      rate: q.rate,
      limits: { min: q.min, max: q.max },
      available,
    });
  } catch (err) {
    return rampErrorResponse(err);
  }
}
