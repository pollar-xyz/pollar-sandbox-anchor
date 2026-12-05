import { assetUnits } from '../ramp/decimal';
import { RampError } from '../ramp/errors';
import type { Ledger } from '../ramp/ledger';
import { RAMP_PAIRS } from '../ramp/pairs';
import { getSettings } from '../settings';
import {
  balancesOf,
  getHederaAccount,
  isExpired,
  isReady,
  mintUsdt,
  parseAccountId,
  type ReadyAccount,
  receiveCheck,
  signUsdtTransfer,
  transactionState,
} from '.';

/** Below this the account cannot be trusted to pay a transfer and a mint, so on-ramps wait. */
const MIN_HBAR = 1;

async function readyAccount(): Promise<ReadyAccount> {
  const account = await getHederaAccount();
  if (!isReady(account)) throw new RampError('not_ready', 'The sandbox has no Hedera account or USDT token yet');
  return account;
}

/**
 * Mints when the treasury would drop under half a batch after paying `units`. The balance comes from the mirror
 * node, a few seconds behind; the half-batch margin covers what was paid in those seconds.
 */
async function ensureTreasury(account: ReadyAccount, units: bigint): Promise<void> {
  const balances = await balancesOf(account);
  const held = balances?.usdtUnits ?? 0n;
  const batch = assetUnits((await getSettings()).hedera_ramp.mint_batch);
  if (held - units >= batch / 2n) return;
  await mintUsdt(account, batch + units);
}

export const hederaLedger: Ledger = {
  pair: RAMP_PAIRS.hedera,
  finiteLiquidity: false,

  parseWallet: parseAccountId,

  async assertCanReceive(wallet) {
    const account = await readyAccount();
    const check = await receiveCheck(wallet, account.token_id);
    if (check === 'no_account') throw new RampError('invalid_request', `Account ${wallet} does not exist on Hedera testnet`);
    if (check === 'not_associated')
      throw new RampError(
        'not_associated',
        `Account ${wallet} is not associated with the USDT token ${account.token_id}: associate it, or enable unlimited automatic associations`,
        { token_id: account.token_id },
      );
  },

  async assertReady() {
    const account = await readyAccount();
    const balances = await balancesOf(account);
    if (!balances) throw new RampError('not_ready', 'The sandbox Hedera account is not on testnet (reset?)');
    if (Number(balances.hbar) < MIN_HBAR) throw new RampError('not_ready', 'The sandbox Hedera account is out of HBAR');
  },

  token: async () => (await getHederaAccount())?.token_id ?? null,

  address: async () => (await getHederaAccount())?.account_id ?? null,

  async balances() {
    const account = await getHederaAccount();
    if (!account?.account_id) return null;
    const balances = await balancesOf(account);
    if (!balances) return null;
    return { address: account.account_id, native: balances.hbar, units: balances.usdtUnits ?? 0n };
  },

  async signPayment(to, units) {
    const account = await readyAccount();
    await ensureTreasury(account, units);
    return signUsdtTransfer(account, to, units);
  },

  paymentState: transactionState,

  expired: async (validUntil) => isExpired(validUntil),

  async confirm(payment) {
    for (;;) {
      const { state } = await transactionState(payment.id);
      if (state !== 'unknown') return state;
      if (isExpired(payment.validUntil)) return (await transactionState(payment.id)).state;
      await new Promise((resolve) => setTimeout(resolve, 2_000));
    }
  },
};
