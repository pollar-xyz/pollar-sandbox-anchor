import type { RampOrder } from '@prisma/client';
import { RAMP_PAIRS, type RampChain } from '@/lib/ramp/pairs';
import { ActionForm } from './action-form';
import { Badge, ErrorBox, Field, formatDate, inputClass, statusTone } from './ui';
import { failRampOrderAction, markRampReceivedAction } from '@/app/admin/(panel)/actions';

type Orders = { ok: true; data: RampOrder[] } | { ok: false; error: string };

/** The REST ramp orders of one chain, with the hand actions an operator may take on an open one. */
export function RampOrdersTable({ chain, orders }: { chain: RampChain; orders: Orders }) {
  const pair = RAMP_PAIRS[chain];
  return (
    <>
      <h2 className="mt-8 mb-3 text-lg font-semibold">Órdenes</h2>
      {!orders.ok ? (
        <ErrorBox error={orders.error} />
      ) : orders.data.length === 0 ? (
        <p className="text-muted text-sm">Todavía no hay órdenes.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-muted text-xs">
              <tr>
                <th className="py-2 pr-3">Creada</th>
                <th className="py-2 pr-3">Tipo</th>
                <th className="py-2 pr-3">Estado</th>
                <th className="py-2 pr-3">Fiat</th>
                <th className="py-2 pr-3">{pair.asset}</th>
                <th className="py-2 pr-3">Wallet</th>
                <th className="py-2 pr-3">Acciones</th>
              </tr>
            </thead>
            <tbody>
              {orders.data.map((o) => (
                <tr key={o.id} className="border-t border-gray-200 align-top">
                  <td className="py-2 pr-3 text-xs whitespace-nowrap">{formatDate(o.created_at)}</td>
                  <td className="py-2 pr-3">{o.direction}</td>
                  <td className="py-2 pr-3">
                    <Badge tone={statusTone(o.status)}>{o.status}</Badge>
                    {o.message && <p className="text-muted mt-1 max-w-xs text-xs">{o.message}</p>}
                  </td>
                  <td className="py-2 pr-3 font-mono text-xs">
                    {o.fiat_amount.toFixed(2)} {o.fiat_code}
                  </td>
                  <td className="py-2 pr-3 font-mono text-xs">
                    {o.crypto_amount.toFixed(6)}
                    {o.tx_signature && (
                      <a
                        className="text-brand ml-1 underline"
                        href={pair.explorerTx(o.tx_signature)}
                        target="_blank"
                        rel="noreferrer"
                      >
                        tx
                      </a>
                    )}
                  </td>
                  <td className="py-2 pr-3 font-mono text-xs">
                    {o.wallet.length > 12 ? `${o.wallet.slice(0, 4)}...${o.wallet.slice(-4)}` : o.wallet}
                  </td>
                  <td className="py-2 pr-3">
                    <div className="flex flex-col gap-2">
                      {o.status === 'awaiting_transfer' && (
                        <ActionForm action={markRampReceivedAction} submitLabel="Transferencia recibida" variant="secondary">
                          <input type="hidden" name="id" value={o.id} />
                        </ActionForm>
                      )}
                      {['awaiting_transfer', 'awaiting_funds', 'received'].includes(o.status) && (
                        <ActionForm
                          action={failRampOrderAction}
                          submitLabel="Marcar error"
                          variant="danger"
                          confirmMessage="La orden termina en error y no se mueve nada. ¿Continuar?"
                        >
                          <input type="hidden" name="id" value={o.id} />
                          <Field label="Nota">
                            <input name="note" required maxLength={200} className={inputClass} />
                          </Field>
                        </ActionForm>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
