import { timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import { env } from '../env';
import { limitByIp } from '../rate-limit';
import { RampError } from './orders';

/**
 * The client name of the API key in the Authorization header, or a 401 to return. Only requests without a valid key
 * spend the per-IP budget: a client polls its open orders from one IP, and its key already identifies it.
 */
export function authenticateClient(request: Request): string | NextResponse {
  const header = request.headers.get('authorization') ?? '';
  const token = header.startsWith('Bearer ') ? Buffer.from(header.slice(7).trim()) : null;
  if (token) {
    for (const pair of env().RAMP_API_KEYS.split(',')) {
      const [name, key] = pair.trim().split('=');
      const expected = Buffer.from(key ?? '');
      if (name && expected.length === token.length && timingSafeEqual(expected, token)) return name;
    }
  }
  return limitByIp(request) ?? rampError(new RampError('invalid_request', 'A valid API key is required'), 401);
}

export function rampError(err: RampError, status = err.status): NextResponse {
  return NextResponse.json(
    {
      error: {
        code: status === 401 ? 'unauthorized' : err.code,
        message: err.message,
        ...(err.details ? { details: err.details } : {}),
      },
    },
    { status },
  );
}

export function rampErrorResponse(err: unknown): NextResponse {
  if (err instanceof RampError) return rampError(err);
  console.error('[ramp] unexpected error', err);
  return NextResponse.json({ error: { code: 'internal', message: 'Internal error' } }, { status: 500 });
}

export async function readJson(request: Request): Promise<Record<string, unknown>> {
  const body: unknown = await request.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body))
    throw new RampError('invalid_request', 'The body must be a JSON object');
  return body as Record<string, unknown>;
}
