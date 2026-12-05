import { PublicKey } from '@solana/web3.js';
import { env } from '../env';
import { RampError } from '../ramp/errors';
import { PaymentRejectedError, type Ledger } from '../ramp/ledger';
import { RAMP_PAIRS } from '../ramp/pairs';
import {
  balancesOf,
  blockHeight,
  confirm,
  getSolanaAccount,
  parseWallet,
  requireSolanaAccount,
  sendSigned,
  signatureState,
  signUsdcTransfer,
  solanaKeypair,
} from '.';

export const solanaLedger: Ledger = {
  pair: RAMP_PAIRS.solana,
  finiteLiquidity: true,

  parseWallet: (value) => parseWallet(value)?.toBase58() ?? null,

  // The payment creates the user's USDC account when it is missing, so any wallet can receive.
  assertCanReceive: async () => {},

  async assertReady() {
    if (!(await getSolanaAccount())) throw new RampError('not_ready', 'The sandbox has no Solana wallet yet');
  },

  token: async () => env().SOLANA_USDC_MINT,

  address: async () => (await getSolanaAccount())?.public_key ?? null,

  async balances() {
    const account = await getSolanaAccount();
    if (!account) return null;
    const { sol, usdcUnits } = await balancesOf(new PublicKey(account.public_key));
    return { address: account.public_key, native: sol, units: usdcUnits };
  },

  async signPayment(to, units) {
    const keypair = solanaKeypair(await requireSolanaAccount());
    const signed = await signUsdcTransfer(keypair, new PublicKey(to), units);
    return {
      id: signed.signature,
      validUntil: BigInt(signed.lastValidBlockHeight),
      async send() {
        try {
          await sendSigned(signed.raw);
        } catch (err) {
          throw new PaymentRejectedError(err instanceof Error ? err.message : String(err));
        }
      },
    };
  },

  paymentState: (id) => signatureState(id),

  expired: async (validUntil) => BigInt(await blockHeight()) > validUntil,

  confirm: (payment) => confirm(payment.id, Number(payment.validUntil)),
};
