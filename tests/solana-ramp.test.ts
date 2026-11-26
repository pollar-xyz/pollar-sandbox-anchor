import { getAssociatedTokenAddressSync } from '@solana/spl-token';
import { Keypair, type ParsedTransactionWithMeta, PublicKey } from '@solana/web3.js';
import { describe, expect, it } from 'vitest';
import { magicOutcome } from '@/lib/magic';
import { dec, fmt, round } from '@/lib/ramp/decimal';
import { quoteRamp, QuoteError } from '@/lib/ramp/pricing';
import { DEFAULT_SETTINGS } from '@/lib/settings';
import { base58, incomingUsdc, parseWallet } from '@/lib/solana';

const MINT = '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU';
const quote = (direction: 'onramp' | 'offramp', fiat: 'USD' | 'ARS', amount: string, denomination: 'fiat' | 'crypto') =>
  quoteRamp(DEFAULT_SETTINGS, { direction, fiat, amount, denomination });

describe('decimal', () => {
  it('rounds and formats', () => {
    expect(fmt(dec('1.005'), 2, 'half')).toBe('1.01');
    expect(fmt(dec('1.005'), 2, 'down')).toBe('1.00');
    expect(fmt(round(dec('0.0000011'), 6, 'up'), 6)).toBe('0.000002');
  });
});

describe('quoteRamp', () => {
  it('on-ramp in fiat converts what is left after the fee', () => {
    // 10 USD: fee 0.10 + 1% = 0.20, 9.80 at 1 USD per USDC.
    expect(quote('onramp', 'USD', '10', 'fiat')).toMatchObject({
      fiatAmount: '10.00',
      usdcAmount: '9.800000',
      feeFiat: '0.20',
    });
  });

  it('on-ramp in crypto keeps the USDC and charges enough fiat for it', () => {
    const q = quote('onramp', 'USD', '5', 'crypto');
    expect(q.usdcAmount).toBe('5.000000');
    expect(dec(q.fiatAmount) - dec(q.feeFiat)).toBeGreaterThanOrEqual(dec('5'));
    expect(q).toMatchObject({ fiatAmount: '5.16', feeFiat: '0.15' });
  });

  it('off-ramp in crypto pays the converted amount less the fee', () => {
    // 5 USDC = 5 USD: fee 0.10 + 2% = 0.20.
    expect(quote('offramp', 'USD', '5', 'crypto')).toMatchObject({
      fiatAmount: '4.80',
      usdcAmount: '5.000000',
      feeFiat: '0.20',
    });
  });

  it('off-ramp in fiat asks for enough USDC to pay that fiat', () => {
    const q = quote('offramp', 'USD', '4.80', 'fiat');
    expect(q.fiatAmount).toBe('4.80');
    expect(q.usdcAmount).toBe('5.000000');
  });

  it('prices ARS at its rate', () => {
    // 2900 ARS: fee 145 + 29 = 174, 2726 / 1450 = 1.88 USDC.
    expect(quote('onramp', 'ARS', '2900', 'fiat')).toMatchObject({ usdcAmount: '1.880000', feeFiat: '174.00' });
  });

  it('refuses amounts outside the limits', () => {
    expect(() => quote('onramp', 'USD', '0.5', 'fiat')).toThrow(QuoteError);
    try {
      quote('onramp', 'USD', '11', 'fiat');
    } catch (err) {
      expect((err as QuoteError).failure).toEqual({ code: 'too_large', min: '1.00', max: '10.00' });
    }
  });
});

describe('magic amounts on the Solana ramp', () => {
  it('reads the cents of USDC and USD amounts', () => {
    expect(magicOutcome('USDC', '5.130000')?.status).toBe('error');
    expect(magicOutcome('USD', '5.66')?.status).toBe('refunded');
    expect(magicOutcome('USDC', '5.130001')).toBeNull();
  });
});

describe('solana helpers', () => {
  it('encodes base58 like web3.js', () => {
    const key = Keypair.generate().publicKey;
    expect(base58(key.toBytes())).toBe(key.toBase58());
    expect(base58(new Uint8Array([0, 0, 1]))).toBe('112');
  });

  it('accepts wallet addresses and refuses program addresses', () => {
    expect(parseWallet(Keypair.generate().publicKey.toBase58())).not.toBeNull();
    // A token account is a program address, off the curve: USDC sent to its own token account is lost.
    const owner = Keypair.generate().publicKey;
    expect(parseWallet(getAssociatedTokenAddressSync(new PublicKey(MINT), owner).toBase58())).toBeNull();
    expect(parseWallet('not-a-key')).toBeNull();
  });

  it('reads an incoming USDC payment with its sender and memo', () => {
    const tx = {
      meta: {
        err: null,
        preTokenBalances: [
          { accountIndex: 1, mint: MINT, owner: 'SANDBOX', uiTokenAmount: { amount: '1000000' } },
          { accountIndex: 2, mint: MINT, owner: 'USER', uiTokenAmount: { amount: '9000000' } },
        ],
        postTokenBalances: [
          { accountIndex: 1, mint: MINT, owner: 'SANDBOX', uiTokenAmount: { amount: '6130000' } },
          { accountIndex: 2, mint: MINT, owner: 'USER', uiTokenAmount: { amount: '3870000' } },
        ],
      },
      transaction: {
        signatures: ['SIG'],
        message: { instructions: [{ program: 'spl-memo', programId: 'x', parsed: 'PSB-ABC' }] },
      },
    } as unknown as ParsedTransactionWithMeta;
    expect(incomingUsdc(tx, 'SANDBOX', MINT)).toEqual({ signature: 'SIG', from: 'USER', units: 5_130_000n, memo: 'PSB-ABC' });
    expect(incomingUsdc(tx, 'USER', MINT)).toBeNull();
  });
});
