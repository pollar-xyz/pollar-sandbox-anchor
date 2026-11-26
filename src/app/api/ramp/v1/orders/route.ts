import { NextResponse } from 'next/server';
import { authenticateClient, rampErrorResponse, readJson } from '@/lib/ramp/http';
import { createOrder } from '@/lib/ramp/orders';
import { serializeOrder } from '@/lib/ramp/serialize';

export const dynamic = 'force-dynamic';

/** Creates an order; the same idempotency_key returns the order it created the first time (200 instead of 201). */
export async function POST(request: Request) {
  const client = authenticateClient(request);
  if (client instanceof NextResponse) return client;
  try {
    const body = await readJson(request);
    const { order, created } = await createOrder(client, {
      direction: body.direction,
      fiat: body.fiat,
      amount: body.amount,
      denomination: body.denomination,
      wallet: body.wallet,
      payee: body.payee,
      idempotency_key: body.idempotency_key,
    });
    return NextResponse.json(serializeOrder(order), { status: created ? 201 : 200 });
  } catch (err) {
    return rampErrorResponse(err);
  }
}
