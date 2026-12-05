import { NextResponse } from 'next/server';
import { env } from '@/lib/env';
import { limitByIp } from '@/lib/rate-limit';
import { RAMP_FIAT_META } from '@/lib/ramp/fiat';
import { rampErrorResponse } from '@/lib/ramp/http';
import { ledgerFor } from '@/lib/ramp/ledgers';
import { getLiquidity } from '@/lib/ramp/orders';
import { RAMP_CHAINS, RAMP_PAIRS, rampConfig, type RampChain } from '@/lib/ramp/pairs';
import { getSettings, type Settings } from '@/lib/settings';

export const dynamic = 'force-dynamic';

async function describe(settings: Settings, chain: RampChain) {
  const pair = RAMP_PAIRS[chain];
  const ledger = ledgerFor(chain);
  const ramp = rampConfig(settings, chain);
  // One chain's node being down must not take the other chain's /info with it.
  const [token, liquidity] = await Promise.all([
    ledger.token().catch(() => null),
    getLiquidity(chain).catch((err) => {
      console.error(`[ramp] /info could not read the ${chain} liquidity`, err);
      return { free: null, address: null };
    }),
  ]);
  return {
    chain,
    network: pair.network,
    asset: pair.asset,
    token,
    decimals: 6,
    fiats: pair.fiats.map((code) => ({
      code,
      country: RAMP_FIAT_META[code].country,
      rail: 'BANK_TRANSFER',
      rate: ramp.rates[code],
      onramp: ramp.onramp[code],
      offramp: ramp.offramp[code],
    })),
    daily_onramp: ramp.dailyOnramp,
    // null `available`: the sandbox mints what it pays on this chain, or the chain could not be read.
    liquidity: { available: ledger.finiteLiquidity ? liquidity.free : null, address: liquidity.address },
  };
}

/**
 * Public: what the ramp prices and how much it can pay out right now, per chain in `assets`. The top-level fields
 * describe Solana USDC, as they did before Hedera.
 */
export async function GET(request: Request) {
  const limited = limitByIp(request);
  if (limited) return limited;
  try {
    const settings = await getSettings();
    const assets = await Promise.all(RAMP_CHAINS.map((chain) => describe(settings, chain)));
    const solana = assets.find((a) => a.chain === 'solana')!;
    return NextResponse.json({
      usdc: { chain: 'solana', network: solana.network, mint: env().SOLANA_USDC_MINT, decimals: 6 },
      fiats: solana.fiats,
      daily_onramp_usdc: solana.daily_onramp,
      liquidity: solana.liquidity,
      expire_minutes: settings.expire_minutes,
      assets,
    });
  } catch (err) {
    return rampErrorResponse(err);
  }
}
