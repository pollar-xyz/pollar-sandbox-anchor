import { safeRead } from '@/lib/admin/action-result';
import { requireAdmin } from '@/lib/admin/session';
import { db } from '@/lib/db';
import { dec } from '@/lib/ramp/decimal';
import { getLiquidity } from '@/lib/ramp/orders';
import { getSettings } from '@/lib/settings';
import { circleFaucetEnabled, DRIP_COOLDOWN_MS, PUBLIC_FAUCET_URL, SOL_FAUCET_URL } from '@/lib/solana/faucet';
import { ActionForm } from '@/app/admin/_components/action-form';
import { BridgeCard } from './bridge-card';
import { Badge, Card, ErrorBox, Field, formatDate, inputClass, PageHeader, statusTone } from '@/app/admin/_components/ui';
import {
  createSolanaWalletAction,
  failRampOrderAction,
  markRampReceivedAction,
  requestDripAction,
} from '@/app/admin/(panel)/actions';

export const dynamic = 'force-dynamic';

const explorer = (path: string) => `https://explorer.solana.com/${path}?cluster=devnet`;

export default async function SolanaPage() {
  await requireAdmin();
  const [liquidity, settings, drips, orders] = await Promise.all([
    safeRead(getLiquidity),
    safeRead(getSettings),
    safeRead(() => db().faucetDrip.findMany({ orderBy: { created_at: 'desc' }, take: 5 })),
    safeRead(() => db().rampOrder.findMany({ orderBy: { created_at: 'desc' }, take: 50 })),
  ]);
  const low =
    liquidity.ok && settings.ok && liquidity.data.address
      ? dec(liquidity.data.free) < dec(settings.data.solana_usdc_alert_threshold)
      : false;
  const lastRequested = drips.ok ? drips.data.find((d) => d.status === 'requested') : undefined;
  const lastLimited = drips.ok ? drips.data.find((d) => d.status === 'rate_limited') : undefined;
  const nextDrip = [
    lastRequested ? new Date(lastRequested.created_at.getTime() + DRIP_COOLDOWN_MS) : null,
    lastLimited?.next_attempt_at ?? null,
  ].reduce<Date | null>((a, b) => (!a || (b && b > a) ? b : a), null);

  return (
    <>
      <PageHeader
        title="Solana devnet"
        description="Wallet que paga los on-ramps y recibe los off-ramps de la API REST, en USDC de Circle."
      />
      {!liquidity.ok ? (
        <ErrorBox error={liquidity.error} />
      ) : !liquidity.data.address ? (
        <Card title="Wallet">
          <p className="text-muted mb-3 text-sm">
            Todavía no hay wallet. Se crea una sola; después hay que cargarle SOL para las fees y USDC de devnet.
          </p>
          <ActionForm action={createSolanaWalletAction} submitLabel="Generar wallet" />
        </Card>
      ) : (
        <div className="grid gap-4 lg:grid-cols-3">
          <Card title="Wallet">
            <a
              href={explorer(`address/${liquidity.data.address}`)}
              target="_blank"
              rel="noreferrer"
              className="text-brand font-mono text-xs break-all hover:underline"
            >
              {liquidity.data.address}
            </a>
            <ul className="mt-3 space-y-0.5 text-sm">
              <li className="flex justify-between">
                <span>SOL</span>
                <span className="font-mono">{liquidity.data.sol}</span>
              </li>
              <li className="flex justify-between">
                <span>USDC</span>
                <span className="font-mono">{liquidity.data.usdc}</span>
              </li>
              <li className="flex justify-between">
                <span>Reservado (on-ramps abiertos)</span>
                <span className="font-mono">{liquidity.data.reserved}</span>
              </li>
              <li className="flex justify-between font-medium">
                <span>Libre</span>
                <span className="font-mono">{liquidity.data.free}</span>
              </li>
            </ul>
            {low && (
              <p className="mt-3 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
                Por debajo del umbral de {settings.ok ? settings.data.solana_usdc_alert_threshold : '-'} USDC. Los on-ramps más
                grandes que el saldo libre se rechazan con no_liquidity.
              </p>
            )}
          </Card>

          <Card title="USDC de Circle">
            {circleFaucetEnabled() ? (
              <>
                <ActionForm action={requestDripAction} submitLabel="Pedir USDC a Circle" variant="secondary" />
                <p className="text-muted mt-2 text-xs">
                  Un pedido cada 2 horas como mínimo; si Circle responde 429, se espera su Retry-After o una hora. El job lo
                  pide solo cuando el saldo libre baja del umbral.
                  {nextDrip && nextDrip > new Date() ? ` Próximo: ${formatDate(nextDrip)}.` : ''}
                </p>
              </>
            ) : (
              <p className="text-sm">
                Sin CIRCLE_API_KEY: cargá USDC a mano en{' '}
                <a className="text-brand underline" href={PUBLIC_FAUCET_URL} target="_blank" rel="noreferrer">
                  faucet.circle.com
                </a>{' '}
                (Solana Devnet, 20 USDC cada 2 horas) a la dirección de la wallet.
              </p>
            )}
            {drips.ok && drips.data.length > 0 && (
              <ul className="text-muted mt-3 space-y-1 text-xs">
                {drips.data.map((d) => (
                  <li key={d.id}>
                    {formatDate(d.created_at)} {d.status} ({d.actor}){d.error ? `: ${d.error}` : ''}
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card title="SOL para fees">
            <p className="text-sm">
              La wallet paga las fees y el rent de la cuenta de USDC de cada usuario nuevo (unos 0.002 SOL). Cargá SOL de devnet
              en{' '}
              <a className="text-brand underline" href={SOL_FAUCET_URL} target="_blank" rel="noreferrer">
                faucet.solana.com
              </a>
              .
            </p>
          </Card>
        </div>
      )}

      {liquidity.ok && liquidity.data.address && <BridgeCard />}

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
                <th className="py-2 pr-3">USDC</th>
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
                    {o.usdc_amount.toFixed(6)}
                    {o.tx_signature && (
                      <a
                        className="text-brand ml-1 underline"
                        href={explorer(`tx/${o.tx_signature}`)}
                        target="_blank"
                        rel="noreferrer"
                      >
                        tx
                      </a>
                    )}
                  </td>
                  <td className="py-2 pr-3 font-mono text-xs">{`${o.wallet.slice(0, 4)}...${o.wallet.slice(-4)}`}</td>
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
