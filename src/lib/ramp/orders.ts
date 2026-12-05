import { randomBytes } from 'node:crypto';
import type { Prisma, RampOrder } from '@prisma/client';
import { db } from '../db';
import { magicOutcome } from '../magic';
import { getSettings, type Settings } from '../settings';
import { assetUnits, dec, fromAssetUnits } from './decimal';
import { RampError } from './errors';
import { RAMP_FIAT_META, type RampFiat } from './fiat';
import { type IncomingPayment, PaymentRejectedError } from './ledger';
import { ledgerFor } from './ledgers';
import { pairOf, rampConfig, type RampChain, type RampPair } from './pairs';
import { type Denomination, type Direction, QuoteError, quoteRamp, type RampQuote } from './pricing';

export { RampError, type RampErrorCode } from './errors';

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

const units = (order: RampOrder) => assetUnits(order.crypto_amount.toFixed(6));

// ─── Liquidity ──────────────────────────────────────────────────────────────

export interface RampLiquidity {
  address: string | null;
  /** SOL or HBAR, for fees. */
  native: string;
  /** The pair's asset the account holds. */
  balance: string;
  reserved: string;
  free: string;
}

async function reservedUnits(client: Client | ReturnType<typeof db>, chain: RampChain): Promise<bigint> {
  const agg = await client.rampOrder.aggregate({
    _sum: { crypto_amount: true },
    where: { chain, direction: 'onramp', status: { in: [...OPEN_ONRAMP] } },
  });
  return assetUnits(agg._sum.crypto_amount?.toFixed(6) ?? '0');
}

export async function getLiquidity(chain: RampChain = 'solana'): Promise<RampLiquidity> {
  const [balances, reserved] = await Promise.all([ledgerFor(chain).balances(), reservedUnits(db(), chain)]);
  if (!balances) return { address: null, native: '0', balance: '0', reserved: '0', free: '0' };
  const free = balances.units > reserved ? balances.units - reserved : 0n;
  return {
    address: balances.address,
    native: balances.native,
    balance: fromAssetUnits(balances.units),
    reserved: fromAssetUnits(reserved),
    free: fromAssetUnits(free),
  };
}

// ─── Quotes and orders ──────────────────────────────────────────────────────

export interface QuoteInput {
  chain?: unknown;
  asset?: unknown;
  direction: unknown;
  fiat: unknown;
  amount: unknown;
  denomination: unknown;
}

interface ParsedQuote {
  pair: RampPair;
  direction: Direction;
  fiat: RampFiat;
  amount: string;
  denomination: Denomination;
}

function parseQuoteInput(input: QuoteInput): ParsedQuote {
  const pair = pairOf(input.chain, input.asset);
  if (!pair) throw new RampError('invalid_request', 'chain and asset must be solana and USDC, or hedera and USDT');
  if (input.direction !== 'onramp' && input.direction !== 'offramp')
    throw new RampError('invalid_request', 'direction must be onramp or offramp');
  if (typeof input.fiat !== 'string' || !(pair.fiats as readonly string[]).includes(input.fiat))
    throw new RampError('invalid_request', `fiat must be ${pair.fiats.join(', ')} on ${pair.label}`);
  if (input.denomination !== 'fiat' && input.denomination !== 'crypto')
    throw new RampError('invalid_request', 'denomination must be fiat or crypto');
  const decimals = input.denomination === 'fiat' ? 2 : 6;
  const amount = typeof input.amount === 'string' ? input.amount.trim() : '';
  if (!new RegExp(`^\\d+(\\.\\d{1,${decimals}})?$`).test(amount) || dec(amount) <= 0n)
    throw new RampError('invalid_request', `amount must be a positive decimal string with up to ${decimals} decimals`);
  return { pair, direction: input.direction, fiat: input.fiat as RampFiat, amount, denomination: input.denomination };
}

export type PairQuote = RampQuote & { pair: RampPair };

export function quote(settings: Settings, input: QuoteInput): PairQuote {
  const parsed = parseQuoteInput(input);
  try {
    return { ...quoteRamp(settings, { ...parsed, chain: parsed.pair.chain }), pair: parsed.pair };
  } catch (err) {
    if (err instanceof QuoteError) {
      const { code, min, max } = err.failure;
      throw new RampError(code, `Amount out of range: ${min} to ${max} ${parsed.fiat}`, { min, max });
    }
    throw err;
  }
}

/** The amount whose cents force a magic outcome: what the user pays, fiat on an on-ramp and crypto on an off-ramp. */
function magicOf(q: PairQuote) {
  return q.direction === 'onramp' ? magicOutcome(q.fiat, q.fiatAmount) : magicOutcome(q.pair.asset, q.cryptoAmount);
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
 * refused when its wallet cannot receive the asset, and, on a chain whose liquidity comes from faucets, when the
 * sandbox does not hold what it would pay, counting what open on-ramps already reserve.
 */
export async function createOrder(client: string, input: CreateOrderInput): Promise<{ order: RampOrder; created: boolean }> {
  const key = typeof input.idempotency_key === 'string' ? input.idempotency_key.trim() : '';
  if (!key || key.length > 200) throw new RampError('invalid_request', 'idempotency_key is required (up to 200 characters)');
  const parsed = parseQuoteInput(input);
  const { pair } = parsed;
  const ledger = ledgerFor(pair.chain);
  const wallet = ledger.parseWallet(input.wallet);
  if (!wallet) throw new RampError('invalid_request', `wallet must be ${pair.walletHint}`);

  const existing = await db().rampOrder.findUnique({ where: { client_idempotency_key: { client, idempotency_key: key } } });
  if (existing) {
    const same =
      existing.chain === pair.chain &&
      existing.direction === parsed.direction &&
      existing.fiat_code === parsed.fiat &&
      existing.wallet === wallet;
    if (!same) throw new RampError('conflict', 'idempotency_key was already used for another order');
    return { order: existing, created: false };
  }

  const settings = await getSettings();
  const q = quote(settings, input);
  const magic = magicOf(q);
  if (magic && (magic.status === 'too_small' || magic.status === 'too_large' || magic.status === 'no_market'))
    throw new RampError(magic.status, magic.message, { min: q.min, max: q.max });
  const payee = parsed.direction === 'offramp' ? parsePayee(parsed.fiat, input.payee) : null;

  await ledger.assertReady();
  const depositAddress = parsed.direction === 'offramp' ? await ledger.address() : null;
  if (parsed.direction === 'onramp') await ledger.assertCanReceive(wallet);
  const balance = parsed.direction === 'onramp' && ledger.finiteLiquidity ? ((await ledger.balances())?.units ?? 0n) : null;

  const expiresAt = new Date(Date.now() + (magic?.status === 'expired' ? 0 : settings.expire_minutes * 60_000));
  try {
    const order = await db().$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${CREATE_LOCK})`;
      if (parsed.direction === 'onramp') {
        // Across every fiat, so splitting buys between currencies does not raise the cap.
        const bought = await tx.rampOrder.aggregate({
          _sum: { crypto_amount: true },
          where: {
            wallet,
            chain: pair.chain,
            direction: 'onramp',
            created_at: { gte: startOfUtcDay() },
            status: { notIn: [...FAILED] },
          },
        });
        const cap = assetUnits(rampConfig(settings, pair.chain).dailyOnramp);
        const used = assetUnits(bought._sum.crypto_amount?.toFixed(6) ?? '0');
        if (used + assetUnits(q.cryptoAmount) > cap) {
          throw new RampError('daily_limit', `This wallet can buy up to ${fromAssetUnits(cap)} ${pair.asset} a day`, {
            cap: fromAssetUnits(cap),
            used: fromAssetUnits(used),
          });
        }
      }
      if (balance !== null) {
        const free = balance - (await reservedUnits(tx, pair.chain));
        if (free < assetUnits(q.cryptoAmount))
          throw new RampError(
            'no_liquidity',
            `The sandbox is out of ${pair.label} ${pair.asset} for now; try a smaller amount or later`,
            { available: fromAssetUnits(free > 0n ? free : 0n) },
          );
      }
      const created = await tx.rampOrder.create({
        data: {
          client,
          idempotency_key: key,
          direction: parsed.direction,
          status: parsed.direction === 'onramp' ? 'awaiting_transfer' : 'awaiting_funds',
          chain: pair.chain,
          asset: pair.asset,
          fiat_code: parsed.fiat,
          fiat_amount: q.fiatAmount,
          crypto_amount: q.cryptoAmount,
          fee_fiat: q.feeFiat,
          rate: q.rate,
          wallet,
          payee: payee ? (payee as unknown as Prisma.InputJsonValue) : undefined,
          deposit_address: depositAddress,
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

/** "Transfer received" (the ticket page, the auto-receive job or the admin), then the asset goes out. */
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
 * Pays a received on-ramp. The payment id is saved with the move to `paying`, before the payment is sent, so a crash
 * leaves an id to look up rather than a payment nobody knows about.
 */
export async function payOnramp(id: string): Promise<RampOrder> {
  const order = await getOrder(id);
  if (order.status !== 'received') return order;
  const ledger = ledgerFor(order.chain);
  let signed;
  try {
    signed = await ledger.signPayment(order.wallet, units(order));
  } catch (err) {
    console.error(`[ramp] could not sign the payment of ${id}`, err);
    return order;
  }
  const paying = await moveNow(
    id,
    'received',
    'paying',
    { pending_signature: signed.id, pending_valid_until: signed.validUntil },
    'system',
  );
  try {
    await signed.send();
  } catch (err) {
    if (err instanceof PaymentRejectedError) {
      const message = `${order.asset} payment rejected: ${err.message.slice(0, 300)}`;
      return moveNow(id, 'paying', 'error', { message, pending_signature: null, pending_valid_until: null }, 'system');
    }
    // It may have reached the chain: `reconcilePayments` settles it by its id.
    console.error(`[ramp] payment of ${id} sent with an unknown outcome`, err);
    return paying;
  }
  // A short wait covers the usual case; anything slower is settled by `reconcilePayments`.
  const state = await Promise.race([
    ledger.confirm(signed).catch(() => 'unknown' as const),
    new Promise<'unknown'>((resolve) => setTimeout(() => resolve('unknown'), 15_000)),
  ]);
  return settlePaying(paying, state);
}

async function settlePaying(order: RampOrder, state: 'confirmed' | 'failed' | 'unknown', error?: string): Promise<RampOrder> {
  const id = order.pending_signature!;
  if (state === 'confirmed')
    return moveNow(
      order.id,
      'paying',
      'completed',
      { tx_signature: id, pending_signature: null, pending_valid_until: null, completed_at: new Date() },
      'system',
      'paid on-chain',
    );
  if (state === 'failed')
    return moveNow(
      order.id,
      'paying',
      'error',
      {
        message: `${order.asset} payment failed on-chain: ${error ?? id}`,
        pending_signature: null,
        pending_valid_until: null,
      },
      'system',
    );
  return order;
}

/** Settles this chain's payments left in `paying`: confirmed, failed, or expired unsent (back to `received`, paid again). */
export async function reconcilePayments(chain: RampChain): Promise<void> {
  const ledger = ledgerFor(chain);
  const paying = await db().rampOrder.findMany({ where: { chain, status: 'paying' }, take: 20 });
  for (const order of paying) {
    try {
      const { state, error } = await ledger.paymentState(order.pending_signature!);
      if (state !== 'unknown') {
        await settlePaying(order, state, error);
      } else if (order.pending_valid_until !== null && (await ledger.expired(order.pending_valid_until))) {
        // Past its validity with the id nowhere: it can never land, so paying again cannot pay twice.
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
    where: { chain, status: 'received', updated_at: { lt: new Date(Date.now() - 30_000) } },
    take: 20,
  });
  for (const order of received) await payOnramp(order.id).catch((err) => console.error(`[ramp] retry of ${order.id}`, err));
}

// ─── Off-ramp ───────────────────────────────────────────────────────────────

async function refund(order: RampOrder, to: string, amount: bigint, note: string): Promise<void> {
  const signed = await ledgerFor(order.chain).signPayment(to, amount);
  const res = await db().rampOrder.updateMany({
    where: { id: order.id, refund_signature: null },
    data: { refund_signature: signed.id },
  });
  if (res.count !== 1) return;
  await db().rampOrderEvent.create({
    data: { order_id: order.id, from_status: order.status, to_status: order.status, actor: 'system', note },
  });
  await signed.send();
}

/** A payment into the sandbox's account, from a watcher. Matched to an off-ramp by its memo; others are ignored. */
export async function handleIncoming(payment: IncomingPayment): Promise<RampOrder | null> {
  const seen = await db().rampOrder.findUnique({ where: { tx_signature: payment.id } });
  if (seen) return seen;
  const memo = payment.memo?.trim();
  if (!memo) return null;
  const order = await db().rampOrder.findUnique({ where: { memo } });
  if (!order || order.direction !== 'offramp' || order.chain !== payment.chain) return null;

  if (order.status !== 'awaiting_funds') {
    // Paid after the order ended: the asset goes back to whoever sent it.
    if (payment.from && !order.refund_signature)
      await refund(order, payment.from, payment.units, `late payment ${payment.id} refunded`);
    return order;
  }

  const received = fromAssetUnits(payment.units);
  const data = { tx_signature: payment.id, expires_at: null };
  if (payment.units < units(order)) {
    const message = `Received ${received} ${order.asset}, expected ${order.crypto_amount.toFixed(6)} ${order.asset}.`;
    return moveNow(order.id, 'awaiting_funds', 'error', { ...data, message }, 'watcher');
  }
  const funded = await moveNow(order.id, 'awaiting_funds', 'funded', data, 'watcher', `${order.asset} received`);
  if (funded.forced_outcome === 'refunded' && payment.from) {
    await refund(funded, payment.from, payment.units, 'magic amount refund');
    return moveNow(funded.id, 'funded', 'refunded', { message: MAGIC_MESSAGES.refunded, forced_outcome: null }, 'system');
  }
  if (funded.forced_outcome === 'error')
    return moveNow(funded.id, 'funded', 'error', { message: MAGIC_MESSAGES.error, forced_outcome: null }, 'system');
  return moveNow(funded.id, 'funded', 'completed', { completed_at: new Date() }, 'system', 'simulated bank payout');
}

// ─── Jobs and admin ─────────────────────────────────────────────────────────

/** Expires orders still waiting on the user past `expires_at`, on every chain. */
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
export async function onrampsAwaitingTransfer(chain: RampChain, seconds: number): Promise<string[]> {
  const rows = await db().rampOrder.findMany({
    where: { chain, status: 'awaiting_transfer', created_at: { lt: new Date(Date.now() - seconds * 1000) } },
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
