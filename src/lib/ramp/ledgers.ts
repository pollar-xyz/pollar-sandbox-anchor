import { hederaLedger } from '../hedera/ledger';
import { solanaLedger } from '../solana/ledger';
import type { Ledger } from './ledger';
import type { RampChain } from './pairs';

const LEDGERS: Record<RampChain, Ledger> = { solana: solanaLedger, hedera: hederaLedger };

export function ledgerFor(chain: string): Ledger {
  const ledger = LEDGERS[chain as RampChain];
  if (!ledger) throw new Error(`No ledger for chain ${chain}`);
  return ledger;
}
