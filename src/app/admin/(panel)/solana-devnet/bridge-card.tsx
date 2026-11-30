import { safeRead } from '@/lib/admin/action-result';
import { stellarUsdc } from '@/lib/cctp/transfers';
import { db } from '@/lib/db';
import { getSettings } from '@/lib/settings';
import { ActionForm } from '@/app/admin/_components/action-form';
import { Badge, Card, ErrorBox, Field, formatDate, inputClass } from '@/app/admin/_components/ui';
import { bridgeFromStellarAction } from '@/app/admin/(panel)/actions';

const stellarTx = (hash: string) => `https://stellar.expert/explorer/testnet/tx/${hash}`;
const solanaTx = (signature: string) => `https://explorer.solana.com/tx/${signature}?cluster=devnet`;

function tone(status: string): 'ok' | 'bad' | 'warn' {
  if (status === 'completed') return 'ok';
  if (status === 'failed') return 'bad';
  return 'warn';
}

/** Moves USDC from the Stellar liquidity wallet (Sozu's 100 an hour) to the Solana wallet with Circle CCTP. */
export async function BridgeCard() {
  const [stellar, settings, transfers] = await Promise.all([
    safeRead(stellarUsdc),
    safeRead(getSettings),
    safeRead(() => db().cctpTransfer.findMany({ orderBy: { created_at: 'desc' }, take: 8 })),
  ]);
  const cfg = settings.ok ? settings.data.solana_bridge : null;

  return (
    <Card title="Traer USDC desde Stellar (CCTP)" className="mt-4">
      {!stellar.ok ? (
        <ErrorBox error={stellar.error} />
      ) : (
        <div className="grid gap-6 lg:grid-cols-2">
          <div>
            <p className="text-sm">
              Disponible en la wallet de liquidez de Stellar:{' '}
              <span className="font-mono font-medium">{stellar.data.available} USDC</span>
              {cfg
                ? ` (siempre quedan ${cfg.stellar_keep} para el DEX; máximo ${cfg.max_per_transfer} por transferencia).`
                : '.'}
            </p>
            <p className="text-muted mt-1 text-xs">
              Approve y burn en Stellar testnet, attestation de Circle y mint en la cuenta de USDC de esta wallet en devnet.
              Tarda unos minutos.
              {cfg && cfg.auto_amount !== '0'
                ? ` Automático: ${cfg.auto_amount} USDC cuando el libre en Solana baja de ${cfg.auto_below}.`
                : ' La reposición automática está apagada (Configuración).'}
            </p>
            <div className="mt-3">
              <ActionForm action={bridgeFromStellarAction} submitLabel="Traer USDC" variant="secondary">
                <Field label="Monto (USDC)">
                  <input name="amount" required inputMode="decimal" pattern="\d+(\.\d{1,6})?" className={inputClass} />
                </Field>
              </ActionForm>
            </div>
          </div>
          <div>
            {transfers.ok && transfers.data.length > 0 ? (
              <ul className="space-y-2 text-xs">
                {transfers.data.map((t) => (
                  <li key={t.id} className="border-b border-gray-100 pb-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono">{t.amount.toFixed(6)} USDC</span>
                      <Badge tone={tone(t.status)}>{t.status}</Badge>
                    </div>
                    <p className="text-muted">
                      {formatDate(t.created_at)} ({t.actor})
                      {t.burn_hash && (
                        <a className="text-brand ml-2 underline" href={stellarTx(t.burn_hash)} target="_blank" rel="noreferrer">
                          burn
                        </a>
                      )}
                      {t.mint_signature && (
                        <a
                          className="text-brand ml-2 underline"
                          href={solanaTx(t.mint_signature)}
                          target="_blank"
                          rel="noreferrer"
                        >
                          mint
                        </a>
                      )}
                    </p>
                    {t.error && <p className="mt-1 text-red-700">{t.error}</p>}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-muted text-sm">Todavía no hay transferencias.</p>
            )}
          </div>
        </div>
      )}
    </Card>
  );
}
