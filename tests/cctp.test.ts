import { Keypair, PublicKey } from '@solana/web3.js';
import { describe, expect, it, vi } from 'vitest';

vi.stubEnv('USDC_ISSUER', 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5');
vi.stubEnv('DATABASE_URL', 'postgresql://unused');
vi.stubEnv('PUBLIC_URL', 'https://sandbox-anchor.example.org');
vi.stubEnv('SECRETS_ENCRYPTION_KEY', Buffer.alloc(32).toString('base64'));
vi.stubEnv('SEP10_JWT_SECRET', 'x'.repeat(40));
vi.stubEnv('AUTH_SECRET', 'y'.repeat(40));
vi.stubEnv('AUTH_GOOGLE_ID', 'id');
vi.stubEnv('AUTH_GOOGLE_SECRET', 'secret');
vi.stubEnv('ADMIN_EMAILS', 'a@b.c');
vi.stubEnv('HORIZON_URL', 'https://horizon-testnet.stellar.org');
vi.stubEnv('FRIENDBOT_URL', 'https://friendbot.stellar.org');
vi.stubEnv('SOZU_FAUCET_URL', 'https://faucet.example.org');
vi.stubEnv('WATCHER_ENABLED', 'false');
vi.stubEnv('STELLAR_RPC_URL', 'https://soroban-testnet.stellar.org');
vi.stubEnv('SOLANA_RPC_URL', 'https://api.devnet.solana.com');
vi.stubEnv('SOLANA_USDC_MINT', '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU');
vi.stubEnv('HEDERA_MIRROR_NODE_URL', 'https://testnet.mirrornode.hedera.com');
vi.stubEnv('RAMP_API_KEYS', `pollar=${'k'.repeat(40)}`);
vi.stubEnv('CIRCLE_API_KEY', '');

const { MESSAGE_TRANSMITTER_V2, parseMessage, pdas, receiveMessageInstruction } = await import('@/lib/cctp/solana');
const { usdcContractId } = await import('@/lib/cctp/stellar');

const MINT = new PublicKey('4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU');

/** A V2 burn message from Stellar (27) to Solana (5): 148-byte header, then the BurnMessage body. */
function burnMessage(recipient: PublicKey, amount: bigint): Buffer {
  const header = Buffer.alloc(148);
  header.writeUInt32BE(1, 0);
  header.writeUInt32BE(27, 4);
  header.writeUInt32BE(5, 8);
  header.fill(7, 12, 44);
  const body = Buffer.alloc(228);
  body.writeUInt32BE(1, 0);
  body.fill(9, 4, 36);
  recipient.toBuffer().copy(body, 36);
  body.write(amount.toString(16).padStart(64, '0'), 68, 'hex');
  return Buffer.concat([header, body]);
}

describe('CCTP on Solana', () => {
  const recipient = Keypair.generate().publicKey;

  it('parses domains, nonce, recipient and amount of a burn message', () => {
    const parsed = parseMessage(burnMessage(recipient, 2_500_000n));
    expect(parsed.sourceDomain).toBe(27);
    expect(parsed.destinationDomain).toBe(5);
    expect(parsed.nonce).toEqual(Buffer.alloc(32, 7));
    expect(parsed.mintRecipient.equals(recipient)).toBe(true);
    expect(parsed.amount).toBe(2_500_000n);
  });

  it('builds receive_message with the payer as caller and the recipient account', () => {
    const payer = Keypair.generate().publicKey;
    const message = burnMessage(recipient, 1_000_000n);
    const ix = receiveMessageInstruction({
      payer,
      message,
      attestation: Buffer.alloc(65, 1),
      mint: MINT,
      recipientTokenAccount: recipient,
      feeRecipient: Keypair.generate().publicKey,
    });
    expect(ix.programId.equals(MESSAGE_TRANSMITTER_V2)).toBe(true);
    expect(ix.keys).toHaveLength(20);
    expect(ix.keys[0]!.pubkey.equals(payer) && ix.keys[1]!.pubkey.equals(payer)).toBe(true);
    expect(ix.keys[4]!.pubkey.equals(pdas.usedNonce(Buffer.alloc(32, 7)))).toBe(true);
    expect(ix.keys[15]!.pubkey.equals(recipient)).toBe(true);
    expect(ix.data.subarray(0, 8)).toEqual(Buffer.from([38, 144, 127, 225, 31, 225, 238, 25]));
  });
});

describe('CCTP on Stellar', () => {
  it('spends the SAC of Circle testnet USDC that the CCTP docs name', () => {
    expect(usdcContractId()).toBe('CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA');
  });
});
