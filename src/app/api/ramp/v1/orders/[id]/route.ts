import { NextResponse } from 'next/server';
import { authenticateClient, rampErrorResponse } from '@/lib/ramp/http';
import { ledgerFor } from '@/lib/ramp/ledgers';
import { getOrder } from '@/lib/ramp/orders';
import { serializeOrder } from '@/lib/ramp/serialize';

export const dynamic = 'force-dynamic';

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const client = authenticateClient(request);
  if (client instanceof NextResponse) return client;
  try {
    const { id } = await params;
    const order = await getOrder(id, client);
    return NextResponse.json(serializeOrder(order, await ledgerFor(order.chain).token()));
  } catch (err) {
    return rampErrorResponse(err);
  }
}
