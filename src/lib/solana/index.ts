import type { SolanaAccount } from '@prisma/client';
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createTransferCheckedInstruction,
  getAssociatedTokenAddressSync,
} from '@solana/spl-token';
import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  Transaction,
  type ParsedTransactionWithMeta,
} from '@solana/web3.js';
import { decryptSecret, encryptSecret } from '../crypto';
import { db } from '../db';
import { env } from '../env';

export const USDC_DECIMALS = 6;
export const SOLANA_NETWORK = 'devnet';

let connection: Connection | undefined;

export function solana(): Connection {
  connection ??= new Connection(env().SOLANA_RPC_URL, 'confirmed');
  return connection;
}

export function usdcMint(): PublicKey {
  return new PublicKey(env().SOLANA_USDC_MINT);
}

export function usdcAccountOf(owner: PublicKey): PublicKey {
  return getAssociatedTokenAddressSync(usdcMint(), owner, true);
}

/** A wallet address a user can hold USDC at: a valid key on the ed25519 curve, not a program address. */
export function parseWallet(address: unknown): PublicKey | null {
  if (typeof address !== 'string') return null;
  try {
    const key = new PublicKey(address);
    return PublicKey.isOnCurve(key.toBytes()) && key.toBase58() === address ? key : null;
  } catch {
    return null;
  }
}

export async function getSolanaAccount(): Promise<SolanaAccount | null> {
  return db().solanaAccount.findFirst({ where: { active: true }, orderBy: { created_at: 'asc' } });
}

export async function requireSolanaAccount(): Promise<SolanaAccount> {
  const account = await getSolanaAccount();
  if (!account) throw new Error('The Solana wallet is not created yet');
  return account;
}

export function solanaKeypair(account: SolanaAccount): Keypair {
  const secret = Buffer.from(decryptSecret(account.secret_enc, env().SECRETS_ENCRYPTION_KEY), 'base64');
  return Keypair.fromSecretKey(new Uint8Array(secret));
}

/** Creates the one Solana wallet. Funding it with SOL and USDC is done from the faucets. */
export async function createSolanaAccount(): Promise<SolanaAccount> {
  if (await getSolanaAccount()) throw new Error('The Solana wallet already exists');
  const keypair = Keypair.generate();
  return db().solanaAccount.create({
    data: {
      public_key: keypair.publicKey.toBase58(),
      secret_enc: encryptSecret(Buffer.from(keypair.secretKey).toString('base64'), env().SECRETS_ENCRYPTION_KEY),
    },
  });
}

export interface SolanaBalances {
  sol: string;
  /** USDC base units; 0 while the token account does not exist. */
  usdcUnits: bigint;
}

export async function balancesOf(owner: PublicKey): Promise<SolanaBalances> {
  const [lamports, token] = await Promise.all([
    solana().getBalance(owner),
    solana()
      .getTokenAccountBalance(usdcAccountOf(owner))
      .catch(() => null),
  ]);
  return { sol: (lamports / LAMPORTS_PER_SOL).toFixed(4), usdcUnits: BigInt(token?.value.amount ?? '0') };
}

export interface SignedTransfer {
  signature: string;
  lastValidBlockHeight: number;
  raw: Buffer;
}

/**
 * Signs a USDC transfer to `to`'s token account, creating it when missing (the sender pays the rent). The signature
 * is known before anything is sent, so the caller records it first and a crash cannot lose a payment.
 */
export async function signUsdcTransfer(from: Keypair, to: PublicKey, units: bigint): Promise<SignedTransfer> {
  const mint = usdcMint();
  const toAccount = usdcAccountOf(to);
  const { blockhash, lastValidBlockHeight } = await solana().getLatestBlockhash('confirmed');
  const tx = new Transaction({ feePayer: from.publicKey, blockhash, lastValidBlockHeight }).add(
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
    createAssociatedTokenAccountIdempotentInstruction(from.publicKey, toAccount, to, mint),
    createTransferCheckedInstruction(usdcAccountOf(from.publicKey), mint, toAccount, from.publicKey, units, USDC_DECIMALS),
  );
  tx.sign(from);
  return { signature: base58(tx.signature!), lastValidBlockHeight, raw: tx.serialize() };
}

export async function sendSigned(raw: Buffer): Promise<void> {
  await solana().sendRawTransaction(raw, { maxRetries: 5 });
}

export type SignatureState = 'confirmed' | 'failed' | 'unknown';

export async function signatureState(signature: string): Promise<{ state: SignatureState; error?: string }> {
  const { value } = await solana().getSignatureStatuses([signature], { searchTransactionHistory: true });
  const status = value[0];
  if (!status) return { state: 'unknown' };
  if (status.err) return { state: 'failed', error: JSON.stringify(status.err) };
  if (status.confirmationStatus === 'confirmed' || status.confirmationStatus === 'finalized') return { state: 'confirmed' };
  return { state: 'unknown' };
}

/** Waits for a signature until it confirms, fails, or its blockhash expires. */
export async function confirm(signature: string, lastValidBlockHeight: number): Promise<SignatureState> {
  for (;;) {
    const { state } = await signatureState(signature);
    if (state !== 'unknown') return state;
    if ((await solana().getBlockHeight('confirmed')) > lastValidBlockHeight) {
      // One last read: it may have landed in the final block.
      return (await signatureState(signature)).state;
    }
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
}

export async function blockHeight(): Promise<number> {
  return solana().getBlockHeight('confirmed');
}

export interface IncomingUsdc {
  signature: string;
  /** The owner whose USDC left; null when the transaction does not show one. */
  from: string | null;
  units: bigint;
  memo: string | null;
}

/** The USDC a transaction credited to `owner`'s token account, with its sender and memo; null if it credited none. */
export function incomingUsdc(tx: ParsedTransactionWithMeta, owner: string, mint: string): IncomingUsdc | null {
  const meta = tx.meta;
  if (!meta || meta.err) return null;
  const amountOf = (list: typeof meta.preTokenBalances, who: (o: string | undefined) => boolean) => {
    const by = new Map<number, bigint>();
    for (const b of list ?? []) if (b.mint === mint && who(b.owner)) by.set(b.accountIndex, BigInt(b.uiTokenAmount.amount));
    return by;
  };
  const preOurs = amountOf(meta.preTokenBalances, (o) => o === owner);
  const postOurs = amountOf(meta.postTokenBalances, (o) => o === owner);
  let received = 0n;
  for (const [index, post] of postOurs) received += post - (preOurs.get(index) ?? 0n);
  if (received <= 0n) return null;

  let from: string | null = null;
  const preOthers = meta.preTokenBalances ?? [];
  for (const b of preOthers) {
    if (b.mint !== mint || b.owner === owner) continue;
    const post = meta.postTokenBalances?.find((p) => p.accountIndex === b.accountIndex);
    if (BigInt(b.uiTokenAmount.amount) > BigInt(post?.uiTokenAmount.amount ?? '0')) from = b.owner ?? null;
  }

  let memo: string | null = null;
  for (const ix of tx.transaction.message.instructions) {
    if ('parsed' in ix && ix.program === 'spl-memo' && typeof ix.parsed === 'string') memo = ix.parsed;
  }
  return { signature: tx.transaction.signatures[0]!, from, units: received, memo };
}

/** Signatures touching `account` newer than `until`, oldest first. */
export async function signaturesSince(account: PublicKey, until: string | null): Promise<string[]> {
  const list = await solana().getSignaturesForAddress(account, { limit: 100, ...(until ? { until } : {}) }, 'confirmed');
  return list
    .filter((s) => !s.err)
    .map((s) => s.signature)
    .reverse();
}

export async function parsedTransaction(signature: string): Promise<ParsedTransactionWithMeta | null> {
  return solana().getParsedTransaction(signature, { maxSupportedTransactionVersion: 0, commitment: 'confirmed' });
}

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

export function base58(bytes: Uint8Array): string {
  let value = 0n;
  for (const byte of bytes) value = value * 256n + BigInt(byte);
  let out = '';
  while (value > 0n) {
    out = ALPHABET[Number(value % 58n)] + out;
    value /= 58n;
  }
  for (const byte of bytes) {
    if (byte !== 0) break;
    out = '1' + out;
  }
  return out;
}
