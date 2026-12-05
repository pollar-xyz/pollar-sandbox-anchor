import { NextResponse } from 'next/server';
import { authenticateClient, rampErrorResponse, readJson } from '@/lib/ramp/http';
import { ledgerFor } from '@/lib/ramp/ledgers';
import { createOrder, findOrderByKey } from '@/lib/ramp/orders';
import { serializeOrder } from '@/lib/ramp/serialize';

export const dynamic = 'force-dynamic';

/** Creates an order; the same idempotency_key returns the order it created the first time (200 instead of 201). */
export async function POST(request: Request) {
  const client = authenticateClient(request);
  if (client instanceof NextResponse) return client;
  try {
    const body = await readJson(request);
    const { order, created } = await createOrder(client, {
      chain: body.chain,
      asset: body.asset,
      direction: body.direction,
      fiat: body.fiat,
      amount: body.amount,
      denomination: body.denomination,
      wallet: body.wallet,
      payee: body.payee,
      idempotency_key: body.idempotency_key,
    });
    const token = await ledgerFor(order.chain).token();
    return NextResponse.json(serializeOrder(order, token), { status: created ? 201 : 200 });
  } catch (err) {
    return rampErrorResponse(err);
  }
}

/** The order this client created under `idempotency_key`, for a client that lost the answer to its POST. */
export async function GET(request: Request) {
  const client = authenticateClient(request);
  if (client instanceof NextResponse) return client;
  try {
    const key = new URL(request.url).searchParams.get('idempotency_key') ?? '';
    const order = await findOrderByKey(client, key);
    return NextResponse.json(serializeOrder(order, await ledgerFor(order.chain).token()));
  } catch (err) {
    return rampErrorResponse(err);
  }
}
