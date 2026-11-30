/**
 * Circle CCTP V2 on Solana devnet, the receiving side only: account derivations, message parsing and the
 * `receive_message` instruction. Ported from pollar-platform `apps/solana-wallet-service/src/core/cctp.ts`, which
 * follows github.com/circlefin/solana-cctp-contracts (IDLs, examples/v2/solana.ts `receiveMessageSol`,
 * programs/v2/message-transmitter-v2/src/message.rs).
 */
import { getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from '@solana/spl-token';
import { PublicKey, SystemProgram, TransactionInstruction } from '@solana/web3.js';

/** The same program ids on devnet and mainnet. */
export const MESSAGE_TRANSMITTER_V2 = new PublicKey('CCTPV2Sm4AdWt5296sk4P66VBZ7bEhcARwFaaS9YPbeC');
export const TOKEN_MESSENGER_MINTER_V2 = new PublicKey('CCTPV2vPZJS2u2BBsUoscuikbYjnpFmbFsvVuJdgUMQe');
export const SOLANA_DOMAIN = 5;

/**
 * Frozen devnet lookup table with the accounts every receive of devnet USDC names (created by pollar-platform's
 * `scripts/create-cctp-lookup-table.mts`). Without it a receive_message is over Solana's 1232-byte limit.
 */
export const RECEIVE_LOOKUP_TABLE = new PublicKey('J73uPCeaBCSCTAez5sHxCpRPdBUyfjammmQXxRbtqwTt');

/** One receive_message takes 182k to 202k compute units, over the default 200k. */
export const RECEIVE_COMPUTE_UNIT_LIMIT = 300_000;

const RECEIVE_DISCRIMINATOR = Buffer.from([38, 144, 127, 225, 31, 225, 238, 25]);

// Header offsets of a V2 message.
const SOURCE_DOMAIN_INDEX = 4;
const DESTINATION_DOMAIN_INDEX = 8;
const NONCE_INDEX = 12;
const SENDER_INDEX = 44;
const MESSAGE_BODY_INDEX = 148;
// BurnMessage V2 body: version (4), burnToken (32), mintRecipient (32), amount (32).
const BURN_TOKEN_INDEX = 4;
const MINT_RECIPIENT_INDEX = 36;
const AMOUNT_INDEX = 68;

const seed = (s: string) => Buffer.from(s, 'utf8');
const pda = (seeds: (Buffer | Uint8Array)[], programId: PublicKey) => PublicKey.findProgramAddressSync(seeds, programId)[0];

export function hexToBuffer(hex: string): Buffer {
  const clean = hex.startsWith('0x') ? hex.slice(2) : hex;
  if (clean.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(clean)) throw new Error(`not hex: ${hex.slice(0, 20)}`);
  return Buffer.from(clean, 'hex');
}

function borshBytes(bytes: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32LE(bytes.length);
  return Buffer.concat([len, bytes]);
}

export const pdas = {
  messageTransmitter: () => pda([seed('message_transmitter')], MESSAGE_TRANSMITTER_V2),
  tokenMessenger: () => pda([seed('token_messenger')], TOKEN_MESSENGER_MINTER_V2),
  tokenMinter: () => pda([seed('token_minter')], TOKEN_MESSENGER_MINTER_V2),
  localToken: (mint: PublicKey) => pda([seed('local_token'), mint.toBuffer()], TOKEN_MESSENGER_MINTER_V2),
  custody: (mint: PublicKey) => pda([seed('custody'), mint.toBuffer()], TOKEN_MESSENGER_MINTER_V2),
  // A domain seed is the decimal string ("27"), not a u32.
  remoteTokenMessenger: (domain: number) =>
    pda([seed('remote_token_messenger'), seed(domain.toString())], TOKEN_MESSENGER_MINTER_V2),
  tokenPair: (domain: number, remoteToken: PublicKey) =>
    pda([seed('token_pair'), seed(domain.toString()), remoteToken.toBuffer()], TOKEN_MESSENGER_MINTER_V2),
  tokenMessengerEventAuthority: () => pda([seed('__event_authority')], TOKEN_MESSENGER_MINTER_V2),
  messageTransmitterEventAuthority: () => pda([seed('__event_authority')], MESSAGE_TRANSMITTER_V2),
  messageTransmitterAuthority: (receiver: PublicKey) =>
    pda([seed('message_transmitter_authority'), receiver.toBuffer()], MESSAGE_TRANSMITTER_V2),
  /** Exists once the message was received: what makes a second receive fail. */
  usedNonce: (nonce: Buffer) => pda([seed('used_nonce'), nonce], MESSAGE_TRANSMITTER_V2),
};

export interface ParsedMessage {
  sourceDomain: number;
  destinationDomain: number;
  nonce: Buffer;
  burnToken: Buffer;
  mintRecipient: PublicKey;
  /** USDC base units (6 decimals). */
  amount: bigint;
}

export function parseMessage(message: Buffer): ParsedMessage {
  if (message.length < MESSAGE_BODY_INDEX + AMOUNT_INDEX + 32)
    throw new Error(`message too short for a CCTP V2 burn message (${message.length} bytes)`);
  const body = message.subarray(MESSAGE_BODY_INDEX);
  // Header and body integers are big-endian (Solidity), unlike Anchor's args.
  return {
    sourceDomain: message.readUInt32BE(SOURCE_DOMAIN_INDEX),
    destinationDomain: message.readUInt32BE(DESTINATION_DOMAIN_INDEX),
    nonce: message.subarray(NONCE_INDEX, SENDER_INDEX),
    burnToken: body.subarray(BURN_TOKEN_INDEX, BURN_TOKEN_INDEX + 32),
    mintRecipient: new PublicKey(body.subarray(MINT_RECIPIENT_INDEX, MINT_RECIPIENT_INDEX + 32)),
    amount: BigInt(`0x${body.subarray(AMOUNT_INDEX, AMOUNT_INDEX + 32).toString('hex')}`),
  };
}

/** `fee_recipient` of the TokenMessenger account: discriminator (8), three keys (96), u32, u8, then the key. */
export function feeRecipientOf(tokenMessengerData: Buffer): PublicKey {
  const offset = 8 + 32 * 3 + 4 + 1;
  return new PublicKey(tokenMessengerData.subarray(offset, offset + 32));
}

export function receiveMessageInstruction(input: {
  payer: PublicKey;
  message: Buffer;
  attestation: Buffer;
  mint: PublicKey;
  recipientTokenAccount: PublicKey;
  feeRecipient: PublicKey;
}): TransactionInstruction {
  const parsed = parseMessage(input.message);
  const data = Buffer.concat([RECEIVE_DISCRIMINATOR, borshBytes(input.message), borshBytes(input.attestation)]);
  const ro = (pubkey: PublicKey) => ({ pubkey, isSigner: false, isWritable: false });
  const w = (pubkey: PublicKey) => ({ pubkey, isSigner: false, isWritable: true });
  return new TransactionInstruction({
    programId: MESSAGE_TRANSMITTER_V2,
    data,
    keys: [
      { pubkey: input.payer, isSigner: true, isWritable: true },
      // The payer also signs as caller: the burn's destination caller is zero, so anyone may relay.
      { pubkey: input.payer, isSigner: true, isWritable: false },
      ro(pdas.messageTransmitterAuthority(TOKEN_MESSENGER_MINTER_V2)),
      ro(pdas.messageTransmitter()),
      w(pdas.usedNonce(parsed.nonce)),
      ro(TOKEN_MESSENGER_MINTER_V2),
      ro(SystemProgram.programId),
      ro(pdas.messageTransmitterEventAuthority()),
      ro(MESSAGE_TRANSMITTER_V2),
      // Remaining accounts, forwarded to the token messenger's handler.
      ro(pdas.tokenMessenger()),
      ro(pdas.remoteTokenMessenger(parsed.sourceDomain)),
      w(pdas.tokenMinter()),
      w(pdas.localToken(input.mint)),
      ro(pdas.tokenPair(parsed.sourceDomain, new PublicKey(parsed.burnToken))),
      w(getAssociatedTokenAddressSync(input.mint, input.feeRecipient, true)),
      w(input.recipientTokenAccount),
      w(pdas.custody(input.mint)),
      ro(TOKEN_PROGRAM_ID),
      ro(pdas.tokenMessengerEventAuthority()),
      ro(TOKEN_MESSENGER_MINTER_V2),
    ],
  });
}
