import { randomBytes } from 'node:crypto';
import type { Prisma, RampOrder } from '@prisma/client';
import { PublicKey } from '@solana/web3.js';
import { db } from '../db';
import { magicOutcome } from '../magic';
import { getSettings, type Settings } from '../settings';
import {
  balancesOf,
  blockHeight,
  confirm,
  getSolanaAccount,
  parseWallet,
  requireSolanaAccount,
  sendSigned,
  signatureState,
  signUsdcTransfer,
  solanaKeypair,
  type IncomingUsdc,
} from '../solana';
import { dec, fmt, fromUsdcUnits, usdcUnits } from './decimal';
import { isRampFiat, RAMP_FIAT_META, type RampFiat } from './fiat';
import { type Denomination, type Direction, QuoteError, quoteRamp, type RampQuote } from './pricing';

// Every status change goes through `move`, conditional on the status it read, so two processes (a click and a job,
// or two replicas) cannot both apply the same step: the second one finds the order changed and stops.
//
// On-ramp:  awaiting_transfer -> received -> paying -> completed
// Off-ramp: awaiting_funds -> funded -> completed
// Any open order may end in error, refunded or expired.

export type Actor = 'client' | 'user' | 'system' | 'watcher' | `admin:${string}`;

export const OPEN_ONRAMP = ['awaiting_transfer', 'received', 'paying'] as const;
export const FAILED = ['error', 'refunded', 'expired'] as const;
export const TERMINAL = ['completed', ...FAILED] as const;

export type RampErrorCode =
  | 'invalid_request'
  | 'not_found'
  | 'conflict'
  | 'too_small'
  | 'too_large'
  | 'no_market'
  | 'daily_limit'
  | 'no_liquidity'
  | 'not_ready'
  | 'invalid_state';

const HTTP_STATUS: Record<RampErrorCode, number> = {
  invalid_request: 400,
  not_found: 404,
  conflict: 409,
  invalid_state: 409,
  no_liquidity: 409,
  too_small: 422,
  too_large: 422,
  no_market: 422,
  daily_limit: 422,
  not_ready: 503,
};

export class RampError extends Error {
  constructor(
    readonly code: RampErrorCode,
    message: string,
    readonly details?: Record<string, string>,
  ) {
    super(message);
    this.name = 'RampError';
  }

  get status(): number {
    return HTTP_STATUS[this.code];
  }
}

type Client = Prisma.TransactionClient;

/** Serializes order creation, so two orders cannot both reserve the same USDC. */
const CREATE_LOCK = 1_340_150;

async function move(
  client: Client,
  order: RampOrder,
  to: string,
  data: Prisma.RampOrderUpdateManyMutationInput,
  actor: Actor,
  note?: string,
): Promise<RampOrder> {
  const res = await client.rampOrder.updateMany({
    where: { id: order.id, status: order.status },
    data: { ...data, status: to },
  });
  if (res.count !== 1) throw new RampError('conflict', `Order ${order.id} changed while it was being updated`);
  await client.rampOrderEvent.create({
    data: { order_id: order.id, from_status: order.status, to_status: to, actor, note: note ?? null },
  });
  return client.rampOrder.findUniqueOrThrow({ where: { id: order.id } });
}

async function moveNow(
  id: string,
  expected: string,
  to: string,
  data: Prisma.RampOrderUpdateManyMutationInput,
  actor: Actor,
  note?: string,
) {
  return db().$transaction(async (client) => {
    const order = await client.rampOrder.findUnique({ where: { id } });
    if (!order) throw new RampError('not_found', `Order ${id} not found`);
    if (order.status !== expected) throw new RampError('invalid_state', `Order ${id} is ${order.status}, expected ${expected}`);
    return move(client, order, to, data, actor, note);
  });
}

// ─── Liquidity ──────────────────────────────────────────────────────────────

export interface RampLiquidity {
  address: string | null;
  sol: string;
  usdc: string;
  reserved: string;
  free: string;
}

async function reservedUnits(client: Client | ReturnType<typeof db>): Promise<bigint> {
  const agg = await client.rampOrder.aggregate({
    _sum: { usdc_amount: true },
    where: { direction: 'onramp', status: { in: [...OPEN_ONRAMP] } },
  });
  return usdcUnits(agg._sum.usdc_amount?.toFixed(6) ?? '0');
}

export async function getLiquidity(): Promise<RampLiquidity> {
  const account = await getSolanaAccount();
  if (!account) return { address: null, sol: '0', usdc: '0', reserved: '0', free: '0' };
  const [balances, reserved] = await Promise.all([balancesOf(new PublicKey(account.public_key)), reservedUnits(db())]);
  const free = balances.usdcUnits > reserved ? balances.usdcUnits - reserved : 0n;
  return {
    address: account.public_key,
    sol: balances.sol,
    usdc: fromUsdcUnits(balances.usdcUnits),
    reserved: fromUsdcUnits(reserved),
    free: fromUsdcUnits(free),
  };
}

// ─── Quotes and orders ──────────────────────────────────────────────────────

export interface QuoteInput {
  direction: unknown;
  fiat: unknown;
  amount: unknown;
  denomination: unknown;
}

function parseQuoteInput(input: QuoteInput): {
  direction: Direction;
  fiat: RampFiat;
  amount: string;
  denomination: Denomination;
} {
  if (input.direction !== 'onramp' && input.direction !== 'offramp')
    throw new RampError('invalid_request', 'direction must be onramp or offramp');
  if (!isRampFiat(input.fiat)) throw new RampError('invalid_request', 'fiat must be ARS, PEN, COP or USD');
  if (input.denomination !== 'fiat' && input.denomination !== 'crypto')
    throw new RampError('invalid_request', 'denomination must be fiat or crypto');
  const decimals = input.denomination === 'fiat' ? 2 : 6;
  const amount = typeof input.amount === 'string' ? input.amount.trim() : '';
  if (!new RegExp(`^\\d+(\\.\\d{1,${decimals}})?$`).test(amount) || dec(amount) <= 0n)
    throw new RampError('invalid_request', `amount must be a positive decimal string with up to ${decimals} decimals`);
  return { direction: input.direction, fiat: input.fiat, amount, denomination: input.denomination };
}

export function quote(settings: Settings, input: QuoteInput): RampQuote {
  const parsed = parseQuoteInput(input);
  try {
    return quoteRamp(settings, parsed);
  } catch (err) {
    if (err instanceof QuoteError) {
      const { code, min, max } = err.failure;
      throw new RampError(code, `Amount out of range: ${min} to ${max} ${parsed.fiat}`, { min, max });
    }
    throw err;
  }
}

/** The amount whose cents force a magic outcome: what the user pays, fiat on an on-ramp and USDC on an off-ramp. */
function magicOf(q: RampQuote) {
  return q.direction === 'onramp' ? magicOutcome(q.fiat, q.fiatAmount) : magicOutcome('USDC', q.usdcAmount);
}

export interface Payee {
  holder: string;
  bank_account: string;
}

function parsePayee(fiat: RampFiat, payee: unknown): Payee {
  const p = (payee ?? {}) as Record<string, unknown>;
  const holder = typeof p.holder === 'string' ? p.holder.trim() : '';
  const account = typeof p.bank_account === 'string' ? p.bank_account.replace(/[\s-]/g, '') : '';
  const { bankField, bankDigits } = RAMP_FIAT_META[fiat];
  if (!holder || holder.length > 120) throw new RampError('invalid_request', 'payee.holder is required');
  if (!new RegExp(`^\\d{${bankDigits.min},${bankDigits.max}}$`).test(account))
    throw new RampError(
      'invalid_request',
      `payee.bank_account (${bankField}) must have ${bankDigits.min} to ${bankDigits.max} digits`,
    );
  return { holder, bank_account: account };
}

export interface CreateOrderInput extends QuoteInput {
  wallet: unknown;
  payee?: unknown;
  idempotency_key: unknown;
}

function startOfUtcDay(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

function newMemo(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return `PSB-${[...randomBytes(10)].map((b) => alphabet[b % alphabet.length]).join('')}`;
}

/**
 * Creates an order, or returns the one this client already created under the same idempotency key. An on-ramp is
 * refused when the wallet does not hold the USDC it would pay, counting what open on-ramps already reserve.
 */
export async function createOrder(client: string, input: CreateOrderInput): Promise<{ order: RampOrder; created: boolean }> {
  const key = typeof input.idempotency_key === 'string' ? input.idempotency_key.trim() : '';
  if (!key || key.length > 200) throw new RampError('invalid_request', 'idempotency_key is required (up to 200 characters)');
  const parsed = parseQuoteInput(input);
  const wallet = parseWallet(input.wallet);
  if (!wallet) throw new RampError('invalid_request', 'wallet must be a Solana wallet address');

  const existing = await db().rampOrder.findUnique({ where: { client_idempotency_key: { client, idempotency_key: key } } });
  if (existing) {
    const same =
      existing.direction === parsed.direction && existing.fiat_code === parsed.fiat && existing.wallet === wallet.toBase58();
    if (!same) throw new RampError('conflict', 'idempotency_key was already used for another order');
    return { order: existing, created: false };
  }

  const settings = await getSettings();
  const q = quote(settings, parsed);
  const magic = magicOf(q);
  if (magic && (magic.status === 'too_small' || magic.status === 'too_large' || magic.status === 'no_market'))
    throw new RampError(magic.status, magic.message, { min: q.min, max: q.max });
  const payee = parsed.direction === 'offramp' ? parsePayee(parsed.fiat, input.payee) : null;

  const account = await getSolanaAccount();
  if (!account) throw new RampError('not_ready', 'The sandbox has no Solana wallet yet');
  const balance = parsed.direction === 'onramp' ? (await balancesOf(new PublicKey(account.public_key))).usdcUnits : 0n;

  const expiresAt = new Date(Date.now() + (magic?.status === 'expired' ? 0 : settings.expire_minutes * 60_000));
  try {
    const order = await db().$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${CREATE_LOCK})`;
      if (parsed.direction === 'onramp') {
        // Across every fiat, so splitting buys between ARS, PEN, COP and USD does not raise the cap.
        const bought = await tx.rampOrder.aggregate({
          _sum: { usdc_amount: true },
          where: {
            wallet: wallet.toBase58(),
            direction: 'onramp',
            created_at: { gte: startOfUtcDay() },
            status: { notIn: [...FAILED] },
          },
        });
        const cap = usdcUnits(settings.solana_ramp.daily_onramp_usdc);
        const used = usdcUnits(bought._sum.usdc_amount?.toFixed(6) ?? '0');
        if (used + usdcUnits(q.usdcAmount) > cap) {
          throw new RampError('daily_limit', `This wallet can buy up to ${fromUsdcUnits(cap)} USDC a day`, {
            cap: fromUsdcUnits(cap),
            used: fromUsdcUnits(used),
          });
        }
      }
      if (parsed.direction === 'onramp') {
        const free = balance - (await reservedUnits(tx));
        if (free < usdcUnits(q.usdcAmount))
          throw new RampError('no_liquidity', 'The sandbox is out of devnet USDC for now; try a smaller amount or later', {
            available: fromUsdcUnits(free > 0n ? free : 0n),
          });
      }
      const created = await tx.rampOrder.create({
        data: {
          client,
          idempotency_key: key,
          direction: parsed.direction,
          status: parsed.direction === 'onramp' ? 'awaiting_transfer' : 'awaiting_funds',
          fiat_code: parsed.fiat,
          fiat_amount: q.fiatAmount,
          usdc_amount: q.usdcAmount,
          fee_fiat: q.feeFiat,
          rate: q.rate,
          wallet: wallet.toBase58(),
          payee: payee ? (payee as unknown as Prisma.InputJsonValue) : undefined,
          deposit_address: parsed.direction === 'offramp' ? account.public_key : null,
          memo: parsed.direction === 'offramp' ? newMemo() : null,
          forced_outcome: magic && (magic.status === 'error' || magic.status === 'refunded') ? magic.status : null,
          expires_at: expiresAt,
        },
      });
      await tx.rampOrderEvent.create({
        data: { order_id: created.id, from_status: null, to_status: created.status, actor: 'client' },
      });
      return created;
    });
    return { order, created: true };
  } catch (err) {
    // A concurrent request with the same key won the insert.
    if ((err as { code?: string }).code === 'P2002') {
      const raced = await db().rampOrder.findUnique({ where: { client_idempotency_key: { client, idempotency_key: key } } });
      if (raced) return { order: raced, created: false };
    }
    throw err;
  }
}

export async function findOrderByKey(client: string, key: string): Promise<RampOrder> {
  const order = key
    ? await db().rampOrder.findUnique({ where: { client_idempotency_key: { client, idempotency_key: key } } })
    : null;
  if (!order) throw new RampError('not_found', 'No order with that idempotency_key');
  return order;
}

export async function getOrder(id: string, client?: string): Promise<RampOrder> {
  const order = /^[0-9a-f-]{36}$/i.test(id) ? await db().rampOrder.findUnique({ where: { id } }) : null;
  if (!order || (client && order.client !== client)) throw new RampError('not_found', `Order ${id} not found`);
  return order;
}

// ─── On-ramp ────────────────────────────────────────────────────────────────

const MAGIC_MESSAGES: Record<string, string> = {
  error: 'Simulated anchor error (magic amount).',
  refunded: 'Simulated refund (magic amount).',
};

/** "Transfer received" (the ticket page, the auto-receive job or the admin), then the USDC goes out. */
export async function markReceived(id: string, actor: Actor): Promise<RampOrder> {
  const order = await db().$transaction(async (client) => {
    const current = await client.rampOrder.findUnique({ where: { id } });
    if (!current || current.direction !== 'onramp') throw new RampError('not_found', `On-ramp ${id} not found`);
    if (current.status !== 'awaiting_transfer')
      throw new RampError('invalid_state', `Order ${id} is ${current.status}, not awaiting a transfer`);
    if (current.forced_outcome) {
      const status = current.forced_outcome;
      return move(client, current, status, { message: MAGIC_MESSAGES[status], forced_outcome: null }, actor, 'magic amount');
    }
    return move(client, current, 'received', { expires_at: null }, actor, 'bank transfer received');
  });
  return order.status === 'received' ? payOnramp(order.id) : order;
}

/**
 * Pays a received on-ramp. The signature is saved with the move to `paying`, before the transaction is sent, so a
 * crash leaves a signature to look up rather than a payment nobody knows about.
 */
export async function payOnramp(id: string): Promise<RampOrder> {
  const order = await getOrder(id);
  if (order.status !== 'received') return order;
  let signed;
  try {
    const keypair = solanaKeypair(await requireSolanaAccount());
    signed = await signUsdcTransfer(keypair, new PublicKey(order.wallet), usdcUnits(order.usdc_amount.toFixed(6)));
  } catch (err) {
    console.error(`[ramp] could not sign the payment of ${id}`, err);
    return order;
  }
  const paying = await moveNow(
    id,
    'received',
    'paying',
    { pending_signature: signed.signature, pending_valid_until: BigInt(signed.lastValidBlockHeight) },
    'system',
  );
  try {
    await sendSigned(signed.raw);
  } catch (err) {
    const message = `USDC payment rejected: ${err instanceof Error ? err.message.slice(0, 300) : String(err)}`;
    return moveNow(id, 'paying', 'error', { message, pending_signature: null, pending_valid_until: null }, 'system');
  }
  // A short wait covers the usual case; anything slower is settled by `reconcilePayments`.
  const state = await Promise.race([
    confirm(signed.signature, signed.lastValidBlockHeight).catch(() => 'unknown' as const),
    new Promise<'unknown'>((resolve) => setTimeout(() => resolve('unknown'), 15_000)),
  ]);
  return settlePaying(paying, state);
}

async function settlePaying(order: RampOrder, state: 'confirmed' | 'failed' | 'unknown', error?: string): Promise<RampOrder> {
  const signature = order.pending_signature!;
  if (state === 'confirmed')
    return moveNow(
      order.id,
      'paying',
      'completed',
      { tx_signature: signature, pending_signature: null, pending_valid_until: null, completed_at: new Date() },
      'system',
      'paid on-chain',
    );
  if (state === 'failed')
    return moveNow(
      order.id,
      'paying',
      'error',
      { message: `USDC payment failed on-chain: ${error ?? signature}`, pending_signature: null, pending_valid_until: null },
      'system',
    );
  return order;
}

/** Settles payments left in `paying`: confirmed, failed, or expired unsent (back to `received`, paid again). */
export async function reconcilePayments(): Promise<void> {
  const paying = await db().rampOrder.findMany({ where: { status: 'paying' }, take: 20 });
  for (const order of paying) {
    try {
      const { state, error } = await signatureState(order.pending_signature!);
      if (state !== 'unknown') {
        await settlePaying(order, state, error);
      } else if (order.pending_valid_until !== null && BigInt(await blockHeight()) > order.pending_valid_until) {
        // The blockhash expired with the signature nowhere: it can never land, so paying again cannot pay twice.
        const again = await moveNow(
          order.id,
          'paying',
          'received',
          { pending_signature: null, pending_valid_until: null },
          'system',
          'payment expired unsent, retrying',
        );
        await payOnramp(again.id);
      }
    } catch (err) {
      if (!(err instanceof RampError)) console.error(`[ramp] could not reconcile ${order.id}`, err);
    }
  }
  const received = await db().rampOrder.findMany({
    where: { status: 'received', updated_at: { lt: new Date(Date.now() - 30_000) } },
    take: 20,
  });
  for (const order of received) await payOnramp(order.id).catch((err) => console.error(`[ramp] retry of ${order.id}`, err));
}

// ─── Off-ramp ───────────────────────────────────────────────────────────────

async function refund(order: RampOrder, to: string, units: bigint, note: string): Promise<void> {
  const keypair = solanaKeypair(await requireSolanaAccount());
  const signed = await signUsdcTransfer(keypair, new PublicKey(to), units);
  const res = await db().rampOrder.updateMany({
    where: { id: order.id, refund_signature: null },
    data: { refund_signature: signed.signature },
  });
  if (res.count !== 1) return;
  await db().rampOrderEvent.create({
    data: { order_id: order.id, from_status: order.status, to_status: order.status, actor: 'system', note },
  });
  await sendSigned(signed.raw);
}

/** A USDC payment into the wallet, from the watcher. Matched to an off-ramp by its memo; others are ignored. */
export async function handleIncoming(payment: IncomingUsdc): Promise<RampOrder | null> {
  const seen = await db().rampOrder.findUnique({ where: { tx_signature: payment.signature } });
  if (seen) return seen;
  const memo = payment.memo?.trim();
  if (!memo) return null;
  const order = await db().rampOrder.findUnique({ where: { memo } });
  if (!order || order.direction !== 'offramp') return null;

  if (order.status !== 'awaiting_funds') {
    // Paid after the order ended: the USDC goes back to whoever sent it.
    if (payment.from && !order.refund_signature)
      await refund(order, payment.from, payment.units, `late payment ${payment.signature} refunded`);
    return order;
  }

  const received = fromUsdcUnits(payment.units);
  const data = { tx_signature: payment.signature, expires_at: null };
  if (payment.units < usdcUnits(order.usdc_amount.toFixed(6))) {
    const message = `Received ${received} USDC, expected ${order.usdc_amount.toFixed(6)} USDC.`;
    return moveNow(order.id, 'awaiting_funds', 'error', { ...data, message }, 'watcher');
  }
  const funded = await moveNow(order.id, 'awaiting_funds', 'funded', data, 'watcher', 'USDC received');
  if (funded.forced_outcome === 'refunded' && payment.from) {
    await refund(funded, payment.from, payment.units, 'magic amount refund');
    return moveNow(funded.id, 'funded', 'refunded', { message: MAGIC_MESSAGES.refunded, forced_outcome: null }, 'system');
  }
  if (funded.forced_outcome === 'error')
    return moveNow(funded.id, 'funded', 'error', { message: MAGIC_MESSAGES.error, forced_outcome: null }, 'system');
  return moveNow(funded.id, 'funded', 'completed', { completed_at: new Date() }, 'system', 'simulated bank payout');
}

// ─── Jobs and admin ─────────────────────────────────────────────────────────

/** Expires orders still waiting on the user past `expires_at`. */
export async function expireOrders(): Promise<number> {
  const stale = await db().rampOrder.findMany({
    where: { status: { in: ['awaiting_transfer', 'awaiting_funds'] }, expires_at: { lt: new Date() } },
    select: { id: true, status: true },
  });
  let count = 0;
  for (const { id, status } of stale) {
    try {
      await moveNow(id, status, 'expired', { message: 'Expired: no user action in time.' }, 'system');
      count++;
    } catch (err) {
      if (!(err instanceof RampError)) throw err;
    }
  }
  return count;
}

/** On-ramps whose ticket has waited longer than `seconds`, for the auto-receive setting. */
export async function onrampsAwaitingTransfer(seconds: number): Promise<string[]> {
  const rows = await db().rampOrder.findMany({
    where: { status: 'awaiting_transfer', created_at: { lt: new Date(Date.now() - seconds * 1000) } },
    select: { id: true },
    take: 20,
  });
  return rows.map((r) => r.id);
}

export async function failOrder(id: string, message: string, actor: Actor): Promise<RampOrder> {
  const order = await getOrder(id);
  if (!['awaiting_transfer', 'awaiting_funds', 'received'].includes(order.status))
    throw new RampError('invalid_state', `Order ${id} is ${order.status} and cannot be failed by hand`);
  return moveNow(id, order.status, 'error', { message }, actor, message);
}
