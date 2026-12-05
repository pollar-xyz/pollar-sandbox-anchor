import { z } from 'zod';

const schema = z.object({
  DATABASE_URL: z.string().min(1),
  PUBLIC_URL: z.url().refine((u) => u.startsWith('https://') || u.startsWith('http://localhost'), 'PUBLIC_URL must be https'),
  SECRETS_ENCRYPTION_KEY: z.string().refine((k) => Buffer.from(k, 'base64').length === 32, 'must be 32 bytes, base64'),
  SEP10_JWT_SECRET: z.string().min(32),
  AUTH_SECRET: z.string().min(32),
  AUTH_GOOGLE_ID: z.string().min(1),
  AUTH_GOOGLE_SECRET: z.string().min(1),
  ADMIN_EMAILS: z.string().min(1),
  HORIZON_URL: z.url(),
  FRIENDBOT_URL: z.url(),
  SOZU_FAUCET_URL: z.url(),
  USDC_ISSUER: z.string().length(56),
  WATCHER_ENABLED: z.enum(['true', 'false']),
  /** Soroban RPC of Stellar testnet: the CCTP burn is a contract call. */
  STELLAR_RPC_URL: z.url(),
  SOLANA_RPC_URL: z.url(),
  SOLANA_USDC_MINT: z.string().min(32).max(44),
  /** Mirror node REST base URL of Hedera testnet, without `/api/v1`: accounts, balances and transaction results. */
  HEDERA_MIRROR_NODE_URL: z.url(),
  /** Clients of the REST ramp API: `name=key` pairs, comma separated. Keys of at least 32 characters. */
  RAMP_API_KEYS: z
    .string()
    .min(1)
    .refine(
      (v) => v.split(',').every((pair) => /^[a-z0-9-]+=\S{32,}$/.test(pair.trim())),
      'RAMP_API_KEYS must be name=key pairs, keys of at least 32 characters',
    ),
  /** Circle API key for the testnet faucet API. Empty: the USDC is loaded by hand from faucet.circle.com. */
  CIRCLE_API_KEY: z.string(),
});

export type Env = z.infer<typeof schema>;

let cached: Env | undefined;

// Read lazily so `next build` can evaluate routes without runtime secrets.
export function env(): Env {
  if (!cached) cached = schema.parse(process.env);
  return cached;
}

export function adminEmails(): string[] {
  return env()
    .ADMIN_EMAILS.split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}
