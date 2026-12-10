import {
  AccountId,
  Client,
  Hbar,
  PrecheckStatusError,
  PrivateKey,
  TokenCreateTransaction,
  TokenMintTransaction,
  TokenSupplyType,
  TokenType,
  type Transaction,
  TransactionId,
  TransferTransaction,
} from '@hiero-ledger/sdk';
import type { HederaAccount } from '@prisma/client';
import { decryptSecret, encryptSecret } from '../crypto';
import { db } from '../db';
import { env } from '../env';
import { PaymentRejectedError, type IncomingPayment, type PaymentState } from '../ramp/ledger';

export const HEDERA_NETWORK = 'testnet';
export const USDT_DECIMALS = 6;
export const TOKEN_NAME = 'Pollar Sandbox USDT';
export const TOKEN_SYMBOL = 'USDT';
// Says it in the token itself, where wallets and HashScan show it: this is not Tether's USDT.
const TOKEN_MEMO = 'Pollar Sandbox test token, not Tether USDT. No value. sandbox-anchor.pollar.xyz';
export const HBAR_FAUCET_URL = 'https://portal.hedera.com/faucet';
/**
 * HBAR under which on-ramps wait (not_ready). Fees are priced in USD: the first payment to an account with unlimited
 * automatic associations also pays its association, about 0.05 USD, which is near 1 HBAR at 5 cents. 5 HBAR covers
 * a few of those and a mint.
 */
export const MIN_HBAR = 5;

const VALID_SECONDS = 120;
/** The mirror node trails consensus by a few seconds: a transaction counts as lost only this long after it expired. */
const MIRROR_LAG_SECONDS = 60;
const MIRROR_TIMEOUT_MS = 10_000;
const TINYBARS_PER_HBAR = 100_000_000;
const MAX_FEE = { transfer: 2, mint: 2, create: 40 };

let client: Client | undefined;

// No operator: every transaction names the sandbox account as its payer and is signed here with its key.
export function hedera(): Client {
  client ??= Client.forTestnet();
  return client;
}

// ─── Mirror node ────────────────────────────────────────────────────────────

/** GET on the mirror node REST API, `path` from `/api/v1`. A 404 is an answer (no such entity), not a failure. */
async function mirrorGet<T>(path: string): Promise<T | null> {
  const base = env().HEDERA_MIRROR_NODE_URL.replace(/\/+$/, '');
  const res = await fetch(`${base}${path}`, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(MIRROR_TIMEOUT_MS),
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Hedera mirror node responded ${res.status} to ${path}`);
  return (await res.json()) as T;
}

interface MirrorAccount {
  account: string;
  deleted: boolean;
  balance: { balance: number };
  max_automatic_token_associations: number;
}

/** An account by `0.0.N` or by EVM address (`0x` + 40 hex). */
export async function mirrorAccount(idOrEvmAddress: string): Promise<MirrorAccount | null> {
  return mirrorGet<MirrorAccount>(`/api/v1/accounts/${encodeURIComponent(idOrEvmAddress)}?transactions=false`);
}

/** The account's balance of `tokenId` in base units, or null when the account is not associated with it. */
export async function tokenBalance(accountId: string, tokenId: string): Promise<bigint | null> {
  const page = await mirrorGet<{ tokens: Array<{ token_id: string; balance: number }> }>(
    `/api/v1/accounts/${encodeURIComponent(accountId)}/tokens?token.id=${encodeURIComponent(tokenId)}&limit=1`,
  );
  const relation = page?.tokens.find((t) => t.token_id === tokenId);
  return relation ? BigInt(relation.balance) : null;
}

export type ReceiveCheck = 'ok' | 'no_account' | 'not_associated';

/**
 * Whether `accountId` can be paid `tokenId`: it is associated with the token, or it associates any token on arrival
 * (`max_automatic_token_associations = -1`, how Pollar creates its wallets). Finite automatic slots count as no:
 * the mirror node does not say how many are used without walking every relationship.
 */
export async function receiveCheck(accountId: string, tokenId: string): Promise<ReceiveCheck> {
  const account = await mirrorAccount(accountId);
  if (!account || account.deleted) return 'no_account';
  if (account.max_automatic_token_associations === -1) return 'ok';
  return (await tokenBalance(accountId, tokenId)) === null ? 'not_associated' : 'ok';
}

export interface MirrorTransaction {
  consensus_timestamp: string;
  /** `0.0.X-seconds-nanos`. */
  transaction_id: string;
  name: string;
  result: string;
  memo_base64: string | null;
  token_transfers?: Array<{ token_id: string; account: string; amount: number }>;
}

/** Up to 100 transfers touching `accountId` after the consensus timestamp `after`, oldest first. */
export async function transfersSince(accountId: string, after: string | null): Promise<MirrorTransaction[]> {
  const since = after ? `&timestamp=gt:${encodeURIComponent(after)}` : '';
  const page = await mirrorGet<{ transactions: MirrorTransaction[] }>(
    `/api/v1/transactions?account.id=${encodeURIComponent(accountId)}&transactiontype=CRYPTOTRANSFER&order=asc&limit=100${since}`,
  );
  return page?.transactions ?? [];
}

/** The `tokenId` a transaction credited to `accountId`, with its sender and memo; null if it credited none. */
export function incomingToken(tx: MirrorTransaction, accountId: string, tokenId: string): IncomingPayment | null {
  if (tx.result !== 'SUCCESS') return null;
  const id = canonicalTxId(tx.transaction_id);
  if (!id) return null;
  const moves = (tx.token_transfers ?? []).filter((t) => t.token_id === tokenId);
  const units = moves.filter((t) => t.account === accountId).reduce((sum, t) => sum + BigInt(t.amount), 0n);
  if (units <= 0n) return null;
  const from = moves.find((t) => t.account !== accountId && t.amount < 0)?.account ?? null;
  const memo = tx.memo_base64 ? Buffer.from(tx.memo_base64, 'base64').toString('utf8') : '';
  return { chain: 'hedera', id, from, units, memo: memo || null };
}

/** What a transaction id became: confirmed, failed with the network's code, or not on the mirror node yet. */
export async function transactionState(id: string): Promise<{ state: PaymentState; error?: string }> {
  const res = await mirrorGet<{ transactions: Array<{ result: string }> }>(`/api/v1/transactions/${mirrorTxId(id)}`);
  const records = res?.transactions ?? [];
  if (records.length === 0) return { state: 'unknown' };
  // A duplicate submission adds a DUPLICATE_TRANSACTION record next to the one that counts.
  if (records.some((r) => r.result === 'SUCCESS')) return { state: 'confirmed' };
  return { state: 'failed', error: records[0]!.result };
}

/** True once a transaction valid until `validUntil` (epoch seconds) can no longer reach consensus or appear. */
export function isExpired(validUntil: bigint, nowMs = Date.now()): boolean {
  return BigInt(Math.floor(nowMs / 1000)) > validUntil + BigInt(MIRROR_LAG_SECONDS);
}

// ─── Ids ────────────────────────────────────────────────────────────────────

/** `0.0.N`, from `0.0.N` or `0.0.N-checksum` (the checksum is verified for testnet and dropped); null otherwise. */
export function parseAccountId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  const match = /^0\.0\.(\d{1,19})(?:-([a-z]{5}))?$/.exec(text);
  if (!match) return null;
  const id = `0.0.${BigInt(match[1]!)}`;
  // `AccountId.fromString` drops the checksum, so `validateChecksum` on its result never fails: compare it instead.
  if (match[2] && AccountId.fromString(id).toStringWithChecksum(hedera()) !== `${id}-${match[2]}`) return null;
  return id;
}

/** `0.0.X@seconds.nanos` (nanos padded to 9), from the SDK's form or the mirror node's `0.0.X-seconds-nanos`. */
export function canonicalTxId(id: string): string | null {
  const match = /^(0\.0\.\d+)[@-](\d+)[.-](\d+)$/.exec(id);
  if (!match) return null;
  return `${match[1]}@${BigInt(match[2]!)}.${BigInt(match[3]!).toString().padStart(9, '0')}`;
}

export function mirrorTxId(id: string): string {
  const canonical = canonicalTxId(id);
  if (!canonical) throw new Error(`Not a Hedera transaction id: ${id}`);
  return canonical.replace('@', '-').replace(/\.(\d{9})$/, '-$1');
}

// ─── The sandbox account ────────────────────────────────────────────────────

export async function getHederaAccount(): Promise<HederaAccount | null> {
  return db().hederaAccount.findFirst({ where: { active: true }, orderBy: { created_at: 'asc' } });
}

export function hederaKey(account: HederaAccount): PrivateKey {
  return PrivateKey.fromStringECDSA(decryptSecret(account.secret_enc, env().SECRETS_ENCRYPTION_KEY));
}

export type ReadyAccount = HederaAccount & { account_id: string; token_id: string };

export function isReady(account: HederaAccount | null): account is ReadyAccount {
  return Boolean(account?.account_id && account.token_id);
}

/**
 * Generates the one ECDSA key. The account appears when HBAR reaches its EVM address (the portal faucet takes one);
 * `resolveAccount` then finds its `0.0.N`.
 */
export async function createHederaKey(): Promise<HederaAccount> {
  if (await getHederaAccount()) throw new Error('The Hedera account already exists');
  const key = PrivateKey.generateECDSA();
  return db().hederaAccount.create({
    data: {
      public_key: key.publicKey.toStringRaw(),
      evm_address: key.publicKey.toEvmAddress().toLowerCase().replace(/^0x/, ''),
      secret_enc: encryptSecret(key.toStringRaw(), env().SECRETS_ENCRYPTION_KEY),
    },
  });
}

/** Saves the `0.0.N` of the key's account once the mirror node shows it. Returns the account as it stands. */
export async function resolveAccount(): Promise<HederaAccount | null> {
  const account = await getHederaAccount();
  if (!account || account.account_id) return account;
  const found = await mirrorAccount(`0x${account.evm_address}`);
  if (!found) return account;
  return db().hederaAccount.update({ where: { id: account.id }, data: { account_id: found.account } });
}

/** Retires the account (after a testnet reset took it), so a new key can be generated. */
export async function retireHederaAccount(): Promise<void> {
  await db().hederaAccount.updateMany({ where: { active: true }, data: { active: false } });
}

export interface HederaBalances {
  hbar: string;
  /** USDT the treasury holds, base units; null before the token exists. */
  usdtUnits: bigint | null;
}

/** Null when the account is not on the mirror node: not funded yet, or wiped by a testnet reset. */
export async function balancesOf(account: HederaAccount): Promise<HederaBalances | null> {
  if (!account.account_id) return null;
  const found = await mirrorAccount(account.account_id);
  if (!found || found.deleted) return null;
  const usdtUnits = account.token_id ? ((await tokenBalance(account.account_id, account.token_id)) ?? 0n) : null;
  return { hbar: (found.balance.balance / TINYBARS_PER_HBAR).toFixed(4), usdtUnits };
}

function prepared<T extends Transaction>(tx: T, payer: string, maxFeeHbar: number): T {
  return tx
    .setTransactionId(TransactionId.generate(payer))
    .setTransactionValidDuration(VALID_SECONDS)
    .setMaxTransactionFee(new Hbar(maxFeeHbar))
    .freezeWith(hedera());
}

/** Sends a signed transaction. A precheck refusal is final (it never reached consensus); anything else is unknown. */
async function submit(tx: Transaction) {
  try {
    return await tx.execute(hedera());
  } catch (err) {
    if (err instanceof PrecheckStatusError) throw new PaymentRejectedError(`Hedera precheck: ${err.status.toString()}`);
    throw err;
  }
}

/** Creates the HTS token: no freeze, KYC, wipe or pause keys, so nothing can stop a holder from moving it. */
export async function createUsdtToken(): Promise<ReadyAccount> {
  const account = await resolveAccount();
  if (!account?.account_id) throw new Error('The Hedera account does not exist yet: send it HBAR first');
  if (account.token_id) throw new Error(`The token already exists: ${account.token_id}`);
  const key = hederaKey(account);
  const tx = prepared(
    new TokenCreateTransaction()
      .setTokenName(TOKEN_NAME)
      .setTokenSymbol(TOKEN_SYMBOL)
      .setTokenMemo(TOKEN_MEMO)
      .setDecimals(USDT_DECIMALS)
      .setInitialSupply(0)
      .setTokenType(TokenType.FungibleCommon)
      .setSupplyType(TokenSupplyType.Infinite)
      .setTreasuryAccountId(account.account_id)
      .setAutoRenewAccountId(account.account_id)
      .setSupplyKey(key.publicKey),
    account.account_id,
    MAX_FEE.create,
  );
  await tx.sign(key);
  const receipt = await (await submit(tx)).getReceipt(hedera());
  const tokenId = receipt.tokenId?.toString();
  if (!tokenId) throw new Error('The token was created but the receipt carries no token id');
  return (await db().hederaAccount.update({ where: { id: account.id }, data: { token_id: tokenId } })) as ReadyAccount;
}

function safeAmount(units: bigint): number {
  if (units <= 0n || units > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error(`Amount out of range: ${units}`);
  return Number(units);
}

/** Mints `units` USDT into the treasury and waits for the receipt. */
export async function mintUsdt(account: ReadyAccount, units: bigint): Promise<void> {
  const key = hederaKey(account);
  const tx = prepared(
    new TokenMintTransaction().setTokenId(account.token_id).setAmount(safeAmount(units)),
    account.account_id,
    MAX_FEE.mint,
  );
  await tx.sign(key);
  await (await submit(tx)).getReceipt(hedera());
}

export interface SignedHederaTransfer {
  id: string;
  validUntil: bigint;
  send: () => Promise<void>;
}

/** Signs a USDT transfer from the treasury to `to`. The id is fixed before anything is sent. */
export async function signUsdtTransfer(account: ReadyAccount, to: string, units: bigint): Promise<SignedHederaTransfer> {
  const amount = safeAmount(units);
  const tx = prepared(
    new TransferTransaction()
      .addTokenTransfer(account.token_id, account.account_id, -amount)
      .addTokenTransfer(account.token_id, to, amount),
    account.account_id,
    MAX_FEE.transfer,
  );
  await tx.sign(hederaKey(account));
  const txId = tx.transactionId!;
  return {
    id: canonicalTxId(txId.toString())!,
    validUntil: BigInt(txId.validStart!.seconds.toString()) + BigInt(VALID_SECONDS),
    send: async () => {
      await submit(tx);
    },
  };
}
