import { NextResponse } from 'next/server';
import { env } from '@/lib/env';
import { limitByIp } from '@/lib/rate-limit';
import { RAMP_FIAT_META, RAMP_FIATS } from '@/lib/ramp/fiat';
import { rampErrorResponse } from '@/lib/ramp/http';
import { getLiquidity } from '@/lib/ramp/orders';
import { getSettings } from '@/lib/settings';
import { SOLANA_NETWORK } from '@/lib/solana';

export const dynamic = 'force-dynamic';

/** Public: what the ramp prices and how much USDC it can pay out right now. */
export async function GET(request: Request) {
  const limited = limitByIp(request);
  if (limited) return limited;
  try {
    const [settings, liquidity] = await Promise.all([getSettings(), getLiquidity()]);
    const ramp = settings.solana_ramp;
    return NextResponse.json({
      usdc: { chain: 'solana', network: SOLANA_NETWORK, mint: env().SOLANA_USDC_MINT, decimals: 6 },
      fiats: RAMP_FIATS.map((code) => ({
        code,
        country: RAMP_FIAT_META[code].country,
        rail: 'BANK_TRANSFER',
        rate: ramp.rates[code],
        onramp: ramp.onramp[code],
        offramp: ramp.offramp[code],
      })),
      daily_onramp_usdc: ramp.daily_onramp_usdc,
      liquidity: { available: liquidity.free, address: liquidity.address },
      expire_minutes: settings.expire_minutes,
    });
  } catch (err) {
    return rampErrorResponse(err);
  }
}
