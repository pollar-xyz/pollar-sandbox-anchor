import type { Metadata } from 'next';
import { ActionForm } from '@/components/anchor/action-form';
import { AnchorShell, CardHeader } from '@/components/anchor/shell';
import { magicAmounts } from '@/lib/magic';
import { isRampFiat } from '@/lib/ramp/fiat';
import { getOrder, RampError, TERMINAL } from '@/lib/ramp/orders';
import { RAMP_PAIRS, type RampChain, type RampPair } from '@/lib/ramp/pairs';
import { bankTicket } from '@/lib/ramp/serialize';
import { simulateTransferAction } from './actions';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Ramp order - Pollar Sandbox', robots: { index: false } };

function statusText(status: string, pair: RampPair): string {
  const texts: Record<string, string> = {
    awaiting_transfer: 'Waiting for your bank transfer',
    received: `Transfer received, sending ${pair.asset}`,
    paying: `Sending ${pair.asset} on ${pair.label}`,
    awaiting_funds: `Waiting for your ${pair.asset}`,
    funded: `${pair.asset} received, paying out`,
    completed: 'Completed',
    error: 'Failed',
    refunded: 'Refunded',
    expired: 'Expired',
  };
  return texts[status] ?? status;
}

const EXPLORER_NAME: Record<RampChain, string> = { solana: 'Solana Explorer', hedera: 'HashScan' };

export default async function RampOrderPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  let order;
  try {
    order = await getOrder(id);
  } catch (err) {
    if (!(err instanceof RampError)) throw err;
    return (
      <AnchorShell>
        <CardHeader title="Order not found" subtitle="Check the link you were given." />
      </AnchorShell>
    );
  }
  const onramp = order.direction === 'onramp';
  const open = !(TERMINAL as readonly string[]).includes(order.status);
  const pair = RAMP_PAIRS[order.chain as RampChain];
  const fiat = `${order.fiat_amount.toFixed(2)} ${order.fiat_code}`;
  const crypto = `${order.crypto_amount.toFixed(6)} ${pair.asset}`;
  const explorer = pair.explorerTx;

  return (
    <AnchorShell>
      {open ? <meta httpEquiv="refresh" content="5" /> : null}
      <CardHeader
        title={onramp ? `Buy ${pair.asset}` : `Sell ${pair.asset}`}
        subtitle={`${statusText(order.status, pair)} · ${pair.label}`}
      />
      <dl className="mt-6 space-y-2 text-sm">
        <Row label={onramp ? 'You pay' : 'You receive'} value={fiat} />
        <Row label={onramp ? 'You receive' : 'You send'} value={crypto} />
        <Row label="Fee" value={`${order.fee_fiat.toFixed(2)} ${order.fiat_code}`} />
        <Row label="Wallet" value={order.wallet} mono />
        {order.message ? <Row label="Message" value={order.message} /> : null}
      </dl>

      {onramp && order.status === 'awaiting_transfer' ? (
        <section className="mt-6">
          <h2 className="text-ink text-sm font-semibold">Bank transfer</h2>
          <dl className="mt-2 space-y-1 text-sm">
            {bankTicket(order)
              .details.slice(0, 5)
              .map((d) => (
                <Row key={d.label} label={d.label} value={d.value} mono />
              ))}
          </dl>
          <div className="mt-6 rounded-xl border-2 border-dashed border-amber-400 bg-amber-50 px-4 py-5 text-sm text-amber-950">
            <p>No money moves in the sandbox. Simulate that the transfer arrived and the {pair.asset} goes to the wallet.</p>
            <div className="mt-4">
              <ActionForm
                action={simulateTransferAction.bind(null, order.id)}
                submitLabel="Simulate transfer"
                pendingLabel={`Sending ${pair.asset}...`}
                buttonClassName="block w-full rounded-full bg-amber-500 px-6 py-3 text-center text-sm font-semibold text-white transition hover:bg-amber-600 disabled:cursor-not-allowed disabled:opacity-60"
              />
            </div>
            {isRampFiat(order.fiat_code) ? (
              <details className="mt-3">
                <summary className="cursor-pointer font-medium">Magic amounts</summary>
                <ul className="mt-2 grid gap-1 font-mono text-xs sm:grid-cols-2">
                  {magicAmounts(order.fiat_code).map(({ cents, status }) => (
                    <li key={cents}>
                      .{cents}: {status}
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
          </div>
        </section>
      ) : null}

      {!onramp && order.status === 'awaiting_funds' ? (
        <section className="mt-6 text-sm">
          <p>
            Send exactly {crypto} to <span className="font-mono break-all">{order.deposit_address}</span> with the memo{' '}
            <span className="font-mono">{order.memo}</span>.
          </p>
        </section>
      ) : null}

      {order.tx_signature ? (
        <p className="mt-6 text-sm">
          <a className="text-brand underline" href={explorer(order.tx_signature)} target="_blank" rel="noreferrer">
            See the {pair.asset} transaction on {EXPLORER_NAME[pair.chain]}
          </a>
        </p>
      ) : null}
      {order.refund_signature ? (
        <p className="mt-2 text-sm">
          <a className="text-brand underline" href={explorer(order.refund_signature)} target="_blank" rel="noreferrer">
            See the refund on {EXPLORER_NAME[pair.chain]}
          </a>
        </p>
      ) : null}
    </AnchorShell>
  );
}

function Row({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex justify-between gap-4">
      <dt className="text-muted shrink-0">{label}</dt>
      <dd className={`text-ink text-right break-all ${mono ? 'font-mono text-xs' : ''}`}>{value}</dd>
    </div>
  );
}
