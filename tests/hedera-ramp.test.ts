import { describe, expect, it } from 'vitest';
import { canonicalTxId, incomingToken, isExpired, type MirrorTransaction, mirrorTxId, parseAccountId } from '@/lib/hedera';
import { quote, RampError } from '@/lib/ramp/orders';
import { pairOf, RAMP_PAIRS } from '@/lib/ramp/pairs';
import { QuoteError, quoteRamp } from '@/lib/ramp/pricing';
import { DEFAULT_SETTINGS } from '@/lib/settings';

const SANDBOX = '0.0.5005';
const USER = '0.0.7007';
const TOKEN = '0.0.9009';

function transfer(overrides: Partial<MirrorTransaction> = {}): MirrorTransaction {
  return {
    consensus_timestamp: '1764900000.000000001',
    transaction_id: `${USER}-1764899990-000000123`,
    name: 'CRYPTOTRANSFER',
    result: 'SUCCESS',
    memo_base64: Buffer.from('PSB-ABC').toString('base64'),
    token_transfers: [
      { token_id: TOKEN, account: USER, amount: -5_130_000 },
      { token_id: TOKEN, account: SANDBOX, amount: 5_130_000 },
    ],
    ...overrides,
  };
}

describe('Hedera ids', () => {
  it('reads both transaction id forms into one, nanos padded', () => {
    expect(canonicalTxId('0.0.7007@1764899990.123')).toBe('0.0.7007@1764899990.000000123');
    expect(canonicalTxId('0.0.7007-1764899990-000000123')).toBe('0.0.7007@1764899990.000000123');
    expect(mirrorTxId('0.0.7007@1764899990.123')).toBe('0.0.7007-1764899990-000000123');
    expect(canonicalTxId('nope')).toBeNull();
  });

  it('takes 0.0.N account ids and nothing else', () => {
    expect(parseAccountId('0.0.7007')).toBe('0.0.7007');
    expect(parseAccountId(' 0.0.007007 ')).toBe('0.0.7007');
    expect(parseAccountId('0.0.7007-ymmdb')).toBe('0.0.7007');
    expect(parseAccountId('0.0.7007-zzzzz')).toBeNull();
    expect(parseAccountId('0x' + 'a'.repeat(40))).toBeNull();
    expect(parseAccountId('1.0.7007')).toBeNull();
    expect(parseAccountId(7007)).toBeNull();
  });

  it('links HashScan with the mirror node id form', () => {
    expect(RAMP_PAIRS.hedera.explorerTx('0.0.7007@1764899990.000000123')).toBe(
      'https://hashscan.io/testnet/transactionsById/0.0.7007-1764899990-000000123',
    );
  });
});

describe('incomingToken', () => {
  it('reads the USDT credited to the treasury, its sender and memo', () => {
    expect(incomingToken(transfer(), SANDBOX, TOKEN)).toEqual({
      chain: 'hedera',
      id: '0.0.7007@1764899990.000000123',
      from: USER,
      units: 5_130_000n,
      memo: 'PSB-ABC',
    });
  });

  it('ignores failed transfers, other tokens and what the treasury paid out', () => {
    expect(incomingToken(transfer({ result: 'INSUFFICIENT_TOKEN_BALANCE' }), SANDBOX, TOKEN)).toBeNull();
    expect(incomingToken(transfer(), SANDBOX, '0.0.1111')).toBeNull();
    expect(incomingToken(transfer(), USER, TOKEN)).toBeNull();
  });

  it('gives a null memo when there is none', () => {
    expect(incomingToken(transfer({ memo_base64: '' }), SANDBOX, TOKEN)?.memo).toBeNull();
  });
});

describe('isExpired', () => {
  it('waits for the mirror node lag past the validity', () => {
    const validUntil = 1_000_000n;
    expect(isExpired(validUntil, 1_000_030_000)).toBe(false);
    expect(isExpired(validUntil, 1_000_061_000)).toBe(true);
  });
});

describe('pairs', () => {
  it('defaults to Solana USDC and knows Hedera USDT', () => {
    expect(pairOf(undefined, undefined)?.chain).toBe('solana');
    expect(pairOf('hedera', 'USDT')?.asset).toBe('USDT');
    expect(pairOf('hedera', undefined)?.asset).toBe('USDT');
    expect(pairOf('hedera', 'USDC')).toBeNull();
    expect(pairOf('polygon', undefined)).toBeNull();
  });

  it('refuses a fiat the chain does not carry', () => {
    expect(() =>
      quote(DEFAULT_SETTINGS, { chain: 'hedera', direction: 'onramp', fiat: 'ARS', amount: '2000', denomination: 'fiat' }),
    ).toThrow(RampError);
  });
});

describe('quoteRamp on Hedera', () => {
  const hedera = (direction: 'onramp' | 'offramp', fiat: 'BOB' | 'USD', amount: string) =>
    quoteRamp(DEFAULT_SETTINGS, { chain: 'hedera', direction, fiat, amount, denomination: 'fiat' });

  it('prices BOB up to 10 USD a buy, past the Solana cap', () => {
    // 69.6 BOB: fee 0.70 + 1% = 1.40, 68.20 / 6.96 = 9.798850 USDT.
    expect(hedera('onramp', 'BOB', '69.6')).toMatchObject({ feeFiat: '1.40', cryptoAmount: '9.798850' });
    expect(() => hedera('onramp', 'BOB', '70')).toThrow(QuoteError);
    expect(() =>
      quoteRamp(DEFAULT_SETTINGS, { direction: 'onramp', fiat: 'BOB', amount: '69.6', denomination: 'fiat' }),
    ).toThrow(QuoteError);
  });

  it('prices generic USD', () => {
    expect(hedera('onramp', 'USD', '10')).toMatchObject({ feeFiat: '0.20', cryptoAmount: '9.800000' });
    expect(hedera('offramp', 'USD', '100').fiatAmount).toBe('100.00');
  });
});
