import { AccountRole, type CctpTransfer, type Prisma } from '@prisma/client';
import { ComputeBudgetProgram, PublicKey, TransactionMessage, VersionedTransaction } from '@solana/web3.js';
import { getActiveAccount, keypairOf } from '../accounts';
import { usdcAsset } from '../assets';
import { db } from '../db';
import { loadAccountOrNull } from '../liquidity/onchain';
import { dec, fmt } from '../ramp/decimal';
import { getLiquidity } from '../ramp/orders';
import { getSettings } from '../settings';
import {
  base58,
  blockHeight,
  getSolanaAccount,
  requireSolanaAccount,
  sendSigned,
  signatureState,
  solana,
  solanaKeypair,
  usdcAccountOf,
  usdcMint,
} from '../solana';
import { fetchAttestation } from './iris';
import {
  feeRecipientOf,
  hexToBuffer,
  parseMessage,
  pdas,
  RECEIVE_COMPUTE_UNIT_LIMIT,
  RECEIVE_LOOKUP_TABLE,
  receiveMessageInstruction,
  SOLANA_DOMAIN,
} from './solana';
import { callState, signApprove, signBurn, STELLAR_DOMAIN, TX_TIMEOUT_SECONDS, waitForCall } from './stellar';

// Every step is conditional on the status it read (`move`), so the admin's click and the job cannot both take one.
//
// pending -> approving -> burning -> burned -> attested -> minting -> completed, or failed.

export const OPEN = ['pending', 'approving', 'burning', 'burned', 'attested', 'minting'] as const;

const AUTO_PAUSE_MS = 10 * 60_000;

export class BridgeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BridgeError';
  }
}

async function move(
  transfer: CctpTransfer,
  to: string,
  data: Prisma.CctpTransferUpdateManyMutationInput = {},
): Promise<CctpTransfer> {
  const res = await db().cctpTransfer.updateMany({
    where: { id: transfer.id, status: transfer.status },
    data: { ...data, status: to },
  });
  if (res.count !== 1) throw new BridgeError(`Transfer ${transfer.id} changed while it was being updated`);
  return db().cctpTransfer.findUniqueOrThrow({ where: { id: transfer.id } });
}

const fail = (transfer: CctpTransfer, error: string) => move(transfer, 'failed', { error: error.slice(0, 500) });

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

// ─── Balances ───────────────────────────────────────────────────────────────

export interface StellarUsdc {
  account: string | null;
  /** Balance less what DEX offers lock (selling liabilities): what a burn can spend. */
  available: string;
}

export async function stellarUsdc(): Promise<StellarUsdc> {
  const wallet = await getActiveAccount(AccountRole.LIQUIDITY);
  if (!wallet) return { account: null, available: '0' };
  const loaded = await loadAccountOrNull(wallet.public_key);
  const usdc = usdcAsset();
  const line = loaded?.balances.find(
    (b) => 'asset_code' in b && b.asset_code === usdc.getCode() && b.asset_issuer === usdc.getIssuer(),
  ) as { balance: string; selling_liabilities?: string } | undefined;
  if (!line) return { account: wallet.public_key, available: '0' };
  const free = dec(line.balance) - dec(line.selling_liabilities ?? '0');
  return { account: wallet.public_key, available: fmt(free > 0n ? free : 0n, 6, 'down') };
}

// ─── Create ─────────────────────────────────────────────────────────────────

/** Starts moving `amount` USDC from the Stellar liquidity wallet to the Solana wallet. One transfer at a time. */
export async function createTransfer(amount: string, actor: string): Promise<CctpTransfer> {
  const value = amount.trim();
  if (!/^\d+(\.\d{1,6})?$/.test(value) || dec(value) <= 0n) throw new BridgeError('Monto inválido (hasta 6 decimales).');
  const { solana_bridge: cfg } = await getSettings();
  if (dec(value) > dec(cfg.max_per_transfer))
    throw new BridgeError(`El máximo por transferencia es ${cfg.max_per_transfer} USDC.`);

  const solanaAccount = await getSolanaAccount();
  if (!solanaAccount) throw new BridgeError('Todavía no hay wallet de Solana.');
  const recipient = usdcAccountOf(new PublicKey(solanaAccount.public_key));
  // receive_message reverts when the recipient token account does not exist.
  if (!(await solana().getAccountInfo(recipient)))
    throw new BridgeError('La wallet de Solana todavía no tiene cuenta de USDC: cargale USDC una vez desde el faucet.');

  const stellar = await stellarUsdc();
  if (!stellar.account) throw new BridgeError('No hay wallet de liquidez en Stellar.');
  const spendable = dec(stellar.available) - dec(cfg.stellar_keep);
  if (spendable < dec(value))
    throw new BridgeError(
      `En Stellar hay ${stellar.available} USDC disponibles y quedan ${cfg.stellar_keep} para el DEX: alcanza para ${fmt(spendable > 0n ? spendable : 0n, 6, 'down')}.`,
    );

  return db().$transaction(async (tx) => {
    if (await tx.cctpTransfer.findFirst({ where: { status: { in: [...OPEN] } } }))
      throw new BridgeError('Ya hay una transferencia en curso: esperá a que termine.');
    return tx.cctpTransfer.create({
      data: {
        status: 'pending',
        amount: value,
        stellar_account: stellar.account!,
        solana_recipient: recipient.toBase58(),
        actor,
      },
    });
  });
}

// ─── Steps ──────────────────────────────────────────────────────────────────

async function stellarKeypair(transfer: CctpTransfer) {
  const wallet = await getActiveAccount(AccountRole.LIQUIDITY);
  if (!wallet || wallet.public_key !== transfer.stellar_account)
    throw new BridgeError('The Stellar liquidity wallet of this transfer is no longer active');
  return keypairOf(wallet);
}

/** USDC at 6 decimals as Stellar's 7. */
const amount7 = (transfer: CctpTransfer) => BigInt(transfer.amount.toFixed(6).replace('.', '')) * 10n;

async function approve(transfer: CctpTransfer): Promise<CctpTransfer> {
  const call = await signApprove(await stellarKeypair(transfer), amount7(transfer));
  const approving = await move(transfer, 'approving', { approve_hash: call.hash });
  await call.send();
  const state = await waitForCall(call.hash, call.validUntil);
  if (state === 'success') return burn(approving);
  if (state === 'failed') return fail(approving, `approve failed on Stellar (${call.hash})`);
  return approving;
}

async function burn(transfer: CctpTransfer): Promise<CctpTransfer> {
  const recipient = new PublicKey(transfer.solana_recipient).toBuffer();
  const call = await signBurn(await stellarKeypair(transfer), amount7(transfer), SOLANA_DOMAIN, recipient);
  const burning = await move(transfer, 'burning', { burn_hash: call.hash, burn_valid_until: call.validUntil });
  await call.send();
  const state = await waitForCall(call.hash, call.validUntil);
  if (state === 'success') return move(burning, 'burned');
  if (state === 'failed') return fail(burning, `deposit_for_burn failed on Stellar (${call.hash}); nothing was burned`);
  return burning;
}

/** A call whose validity passed with no result can never land: what was signed under it moved nothing. */
const expired = (since: Date) => Date.now() > since.getTime() + (TX_TIMEOUT_SECONDS + 30) * 1000;

async function resumeApproving(transfer: CctpTransfer): Promise<CctpTransfer> {
  const state = await callState(transfer.approve_hash!);
  if (state === 'success') return burn(transfer);
  if (state === 'failed') return fail(transfer, `approve failed on Stellar (${transfer.approve_hash})`);
  return expired(transfer.updated_at) ? fail(transfer, 'approve never landed on Stellar') : transfer;
}

async function resumeBurning(transfer: CctpTransfer): Promise<CctpTransfer> {
  const state = await callState(transfer.burn_hash!);
  if (state === 'success') return move(transfer, 'burned');
  if (state === 'failed')
    return fail(transfer, `deposit_for_burn failed on Stellar (${transfer.burn_hash}); nothing was burned`);
  return transfer.burn_valid_until && expired(transfer.burn_valid_until)
    ? fail(transfer, 'deposit_for_burn never landed on Stellar; nothing was burned')
    : transfer;
}

async function attest(transfer: CctpTransfer): Promise<CctpTransfer> {
  const found = await fetchAttestation(STELLAR_DOMAIN, transfer.burn_hash!);
  if (!found) return transfer;
  const parsed = parseMessage(hexToBuffer(found.message));
  if (
    parsed.sourceDomain !== STELLAR_DOMAIN ||
    parsed.destinationDomain !== SOLANA_DOMAIN ||
    parsed.mintRecipient.toBase58() !== transfer.solana_recipient
  )
    return fail(transfer, 'the attested message is not this transfer (domains or recipient differ)');
  return move(transfer, 'attested', { message: found.message, attestation: found.attestation });
}

async function nonceUsed(message: Buffer): Promise<boolean> {
  return (await solana().getAccountInfo(pdas.usedNonce(parseMessage(message).nonce))) !== null;
}

async function mint(transfer: CctpTransfer): Promise<CctpTransfer> {
  const message = hexToBuffer(transfer.message!);
  // The destination caller is zero, so anyone may have relayed it already.
  if (await nonceUsed(message)) return move(transfer, 'completed', { error: null });

  const payer = solanaKeypair(await requireSolanaAccount());
  const [messenger, lookup, latest] = await Promise.all([
    solana().getAccountInfo(pdas.tokenMessenger()),
    solana().getAddressLookupTable(RECEIVE_LOOKUP_TABLE),
    solana().getLatestBlockhash('confirmed'),
  ]);
  if (!messenger) throw new BridgeError('CCTP token messenger account not found on devnet');
  if (!lookup.value) throw new BridgeError(`CCTP lookup table ${RECEIVE_LOOKUP_TABLE.toBase58()} not found on devnet`);

  const instructions = [
    ComputeBudgetProgram.setComputeUnitLimit({ units: RECEIVE_COMPUTE_UNIT_LIMIT }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
    receiveMessageInstruction({
      payer: payer.publicKey,
      message,
      attestation: hexToBuffer(transfer.attestation!),
      mint: usdcMint(),
      recipientTokenAccount: new PublicKey(transfer.solana_recipient),
      feeRecipient: feeRecipientOf(Buffer.from(messenger.data)),
    }),
  ];
  const compiled = new TransactionMessage({
    payerKey: payer.publicKey,
    recentBlockhash: latest.blockhash,
    instructions,
  }).compileToV0Message([lookup.value]);
  const tx = new VersionedTransaction(compiled);
  tx.sign([payer]);
  const signature = base58(tx.signatures[0]!);
  const minting = await move(transfer, 'minting', {
    mint_signature: signature,
    mint_valid_until: BigInt(latest.lastValidBlockHeight),
  });
  try {
    await sendSigned(Buffer.from(tx.serialize()));
  } catch (err) {
    return move(minting, 'attested', { mint_signature: null, mint_valid_until: null, error: errorText(err) });
  }
  return minting;
}

async function resumeMinting(transfer: CctpTransfer): Promise<CctpTransfer> {
  const { state, error } = await signatureState(transfer.mint_signature!);
  if (state === 'confirmed') return move(transfer, 'completed', { error: null });
  const message = hexToBuffer(transfer.message!);
  if (state === 'failed') {
    if (await nonceUsed(message)) return move(transfer, 'completed', { error: null });
    return move(transfer, 'attested', { mint_signature: null, mint_valid_until: null, error: `mint failed: ${error}` });
  }
  // Expired unsent: it can never land, so minting again cannot mint twice (and the nonce forbids it anyway).
  if (transfer.mint_valid_until !== null && BigInt(await blockHeight()) > transfer.mint_valid_until)
    return move(transfer, 'attested', { mint_signature: null, mint_valid_until: null });
  return transfer;
}

const STEPS: Record<string, (t: CctpTransfer) => Promise<CctpTransfer>> = {
  pending: approve,
  approving: resumeApproving,
  burning: resumeBurning,
  burned: attest,
  attested: mint,
  minting: resumeMinting,
};

/** One pass over every open transfer, from the Solana job. */
export async function advanceTransfers(): Promise<void> {
  const open = await db().cctpTransfer.findMany({ where: { status: { in: [...OPEN] } }, orderBy: { created_at: 'asc' } });
  for (const transfer of open) {
    try {
      const next = await STEPS[transfer.status]!(transfer);
      if (next.status !== transfer.status) console.info(`[cctp] ${transfer.id}: ${transfer.status} -> ${next.status}`);
    } catch (err) {
      if (err instanceof BridgeError && /changed while/.test(err.message)) continue;
      console.error(`[cctp] ${transfer.id} (${transfer.status}) failed a step`, err);
      if (transfer.status === 'pending') await fail(transfer, errorText(err)).catch(() => {});
    }
  }
}

/** Starts a transfer of `auto_amount` when the Solana wallet's free USDC is under `auto_below`. */
export async function autoBridge(): Promise<void> {
  const { solana_bridge: cfg } = await getSettings();
  if (dec(cfg.auto_amount) <= 0n) return;
  const last = await db().cctpTransfer.findFirst({ orderBy: { created_at: 'desc' } });
  // One at a time, and a pause after any transfer so a failing step does not repeat every tick.
  if (last && ((OPEN as readonly string[]).includes(last.status) || Date.now() - last.created_at.getTime() < AUTO_PAUSE_MS))
    return;
  const liquidity = await getLiquidity();
  if (!liquidity.address || dec(liquidity.free) >= dec(cfg.auto_below)) return;
  try {
    const transfer = await createTransfer(cfg.auto_amount, 'system');
    console.info(`[cctp] auto transfer ${transfer.id} of ${cfg.auto_amount} USDC`);
  } catch (err) {
    if (err instanceof BridgeError) console.warn(`[cctp] auto transfer skipped: ${err.message}`);
    else throw err;
  }
}
