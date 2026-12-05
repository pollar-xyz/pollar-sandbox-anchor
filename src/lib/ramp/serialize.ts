import { createHash } from 'node:crypto';
import type { RampOrder } from '@prisma/client';
import { publicUrl } from '../stellar';
import { RAMP_FIAT_META, type RampFiat } from './fiat';
import { RAMP_PAIRS, type RampChain } from './pairs';

const BANK_HOLDER = 'POLLAR SANDBOX SA';

/** Deterministic digits from a seed, so a ticket always shows the same fake bank numbers. */
function digits(seed: string, length: number): string {
  let out = '';
  for (let counter = 0; out.length < length; counter++) {
    for (const byte of createHash('sha256').update(`${seed}:${counter}`).digest()) {
      if (byte < 250) out += String(byte % 10);
      if (out.length === length) break;
    }
  }
  return out;
}

export function ticketUrl(order: RampOrder): string {
  return publicUrl(`/ramp/${order.id}`);
}

export interface BankTicket {
  amount: string;
  currency: string;
  reference: string;
  details: Array<{ label: string; value: string }>;
  link: string;
}

export function bankTicket(order: RampOrder): BankTicket {
  const meta = RAMP_FIAT_META[order.fiat_code as RampFiat];
  const reference = digits(`ref:${order.id}`, 8);
  return {
    amount: order.fiat_amount.toFixed(2),
    currency: order.fiat_code,
    reference,
    details: [
      { label: 'Holder', value: BANK_HOLDER },
      { label: 'Bank', value: meta.bankName },
      { label: meta.bankField, value: digits(`account:${order.id}`, meta.bankDigits.max) },
      { label: 'Alias', value: meta.alias },
      { label: 'Reference', value: reference },
      { label: 'Note', value: 'Sandbox: no real money. Open the link and press "Simulate transfer".' },
    ],
    link: ticketUrl(order),
  };
}

/**
 * The order as the REST API returns it. `token` is the asset's identifier on its chain (the USDC mint, the USDT token
 * id). `usdc` keeps the shape clients of the Solana-only API read, and is null on any other asset.
 */
export function serializeOrder(order: RampOrder, token: string | null) {
  const onramp = order.direction === 'onramp';
  const pair = RAMP_PAIRS[order.chain as RampChain];
  const amount = order.crypto_amount.toFixed(6);
  return {
    id: order.id,
    direction: order.direction,
    status: order.status,
    fiat: { code: order.fiat_code, amount: order.fiat_amount.toFixed(2) },
    crypto: { asset: order.asset, amount, token, chain: pair.chain, network: pair.network },
    usdc: order.asset === 'USDC' ? { amount, mint: token, chain: pair.chain, network: pair.network } : null,
    fee: { amount: order.fee_fiat.toFixed(2), currency: order.fiat_code },
    rate: order.rate.toFixed(7).replace(/\.?0+$/, ''),
    wallet: order.wallet,
    bank_transfer: onramp && order.status === 'awaiting_transfer' ? bankTicket(order) : null,
    deposit: onramp ? null : { address: order.deposit_address, memo: order.memo },
    tx_signature: order.tx_signature,
    refund_signature: order.refund_signature,
    message: order.message,
    expires_at: order.expires_at?.toISOString() ?? null,
    completed_at: order.completed_at?.toISOString() ?? null,
    created_at: order.created_at.toISOString(),
    updated_at: order.updated_at.toISOString(),
    link: onramp ? ticketUrl(order) : null,
  };
}

export type SerializedOrder = ReturnType<typeof serializeOrder>;
