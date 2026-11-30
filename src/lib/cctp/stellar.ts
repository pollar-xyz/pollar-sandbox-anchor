import {
  Address,
  BASE_FEE,
  Contract,
  type Keypair,
  nativeToScVal,
  rpc,
  TransactionBuilder,
  type xdr,
} from '@stellar/stellar-sdk';
import { env } from '../env';
import { usdcAsset } from '../assets';
import { NETWORK_PASSPHRASE } from '../stellar';

/** Circle CCTP on Stellar testnet (domain 27), from developers.circle.com/cctp/references/stellar-contracts. */
export const STELLAR_DOMAIN = 27;
export const STELLAR_TOKEN_MESSENGER_MINTER = 'CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP';
/** 2000 = standard transfer, the only kind Stellar sources and free of fees. */
export const STANDARD_FINALITY = 2000;
/** About a day of ledgers: long enough for the burn that follows the approve. */
const APPROVE_EXPIRATION_LEDGERS = 17_280;
/** How long a signed transaction stays valid. A hash still unknown past it can never land. */
export const TX_TIMEOUT_SECONDS = 120;

let server: rpc.Server | undefined;

export function soroban(): rpc.Server {
  server ??= new rpc.Server(env().STELLAR_RPC_URL);
  return server;
}

/** The Stellar Asset Contract of Circle's testnet USDC: what the burn spends. */
export function usdcContractId(): string {
  return usdcAsset().contractId(NETWORK_PASSPHRASE);
}

export interface SignedCall {
  hash: string;
  validUntil: Date;
  send(): Promise<void>;
}

/**
 * Builds, simulates and signs one contract call. The hash is known before anything is sent, so the caller records
 * it first and a crash leaves a hash to look up rather than a call nobody knows about.
 */
async function signCall(source: Keypair, contractId: string, method: string, args: xdr.ScVal[]): Promise<SignedCall> {
  const account = await soroban().getAccount(source.publicKey());
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: NETWORK_PASSPHRASE })
    .addOperation(new Contract(contractId).call(method, ...args))
    .setTimeout(TX_TIMEOUT_SECONDS)
    .build();
  const prepared = await soroban().prepareTransaction(tx);
  prepared.sign(source);
  return {
    hash: prepared.hash().toString('hex'),
    validUntil: new Date(Date.now() + TX_TIMEOUT_SECONDS * 1000),
    async send() {
      const sent = await soroban().sendTransaction(prepared);
      if (sent.status === 'ERROR' || sent.status === 'TRY_AGAIN_LATER')
        throw new Error(`Soroban refused ${method}: ${sent.status} ${JSON.stringify(sent.errorResult ?? '')}`.slice(0, 400));
    },
  };
}

/** Lets the TokenMessengerMinter take exactly `amount7` from `owner`: `deposit_for_burn` spends it with transfer_from. */
export async function signApprove(owner: Keypair, amount7: bigint): Promise<SignedCall> {
  const { sequence } = await soroban().getLatestLedger();
  return signCall(owner, usdcContractId(), 'approve', [
    new Address(owner.publicKey()).toScVal(),
    new Address(STELLAR_TOKEN_MESSENGER_MINTER).toScVal(),
    nativeToScVal(amount7, { type: 'i128' }),
    nativeToScVal(sequence + APPROVE_EXPIRATION_LEDGERS, { type: 'u32' }),
  ]);
}

/**
 * Burns `amount7` (7 decimals) toward `destinationDomain`, minting to `mintRecipient32`: on Solana, the recipient's
 * USDC token account, never the wallet itself. Destination caller zero: anyone may relay the mint.
 */
export async function signBurn(owner: Keypair, amount7: bigint, destinationDomain: number, mintRecipient32: Buffer) {
  if (mintRecipient32.length !== 32) throw new Error('mint recipient must be 32 bytes');
  return signCall(owner, STELLAR_TOKEN_MESSENGER_MINTER, 'deposit_for_burn', [
    new Address(owner.publicKey()).toScVal(),
    nativeToScVal(amount7, { type: 'i128' }),
    nativeToScVal(destinationDomain, { type: 'u32' }),
    nativeToScVal(mintRecipient32),
    new Address(usdcContractId()).toScVal(),
    nativeToScVal(Buffer.alloc(32)),
    nativeToScVal(0n, { type: 'i128' }),
    nativeToScVal(STANDARD_FINALITY, { type: 'u32' }),
  ]);
}

export type CallState = 'success' | 'failed' | 'unknown';

export async function callState(hash: string): Promise<CallState> {
  const res = await soroban().getTransaction(hash);
  if (res.status === rpc.Api.GetTransactionStatus.SUCCESS) return 'success';
  if (res.status === rpc.Api.GetTransactionStatus.FAILED) return 'failed';
  return 'unknown';
}

/** Polls a sent call until it lands or `deadline` passes. */
export async function waitForCall(hash: string, deadline: Date): Promise<CallState> {
  for (;;) {
    const state = await callState(hash);
    if (state !== 'unknown' || Date.now() > deadline.getTime() + 10_000) return state;
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
}
