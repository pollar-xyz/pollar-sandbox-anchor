import { safeRead } from '@/lib/admin/action-result';
import { requireAdmin } from '@/lib/admin/session';
import { db } from '@/lib/db';
import { balancesOf, getHederaAccount, HBAR_FAUCET_URL, MIN_HBAR, TOKEN_NAME } from '@/lib/hedera';
import { fromAssetUnits } from '@/lib/ramp/decimal';
import { RAMP_PAIRS } from '@/lib/ramp/pairs';
import { getSettings } from '@/lib/settings';
import { ActionForm } from '@/app/admin/_components/action-form';
import { RampOrdersTable } from '@/app/admin/_components/ramp-orders';
import { Card, ErrorBox, Field, inputClass, PageHeader } from '@/app/admin/_components/ui';
import {
  createHederaKeyAction,
  createUsdtTokenAction,
  mintUsdtAction,
  resolveHederaAccountAction,
  retireHederaAccountAction,
} from '@/app/admin/(panel)/actions';

export const dynamic = 'force-dynamic';

const hashscan = (path: string) => `https://hashscan.io/testnet/${path}`;

async function readAccount() {
  const account = await getHederaAccount();
  return { account, balances: account ? await balancesOf(account) : null };
}

export default async function HederaPage() {
  await requireAdmin();
  const [state, settings, orders] = await Promise.all([
    safeRead(readAccount),
    safeRead(getSettings),
    safeRead(() => db().rampOrder.findMany({ where: { chain: 'hedera' }, orderBy: { created_at: 'desc' }, take: 50 })),
  ]);
  const account = state.ok ? state.data.account : null;
  const balances = state.ok ? state.data.balances : null;
  const lowHbar = balances && settings.ok ? Number(balances.hbar) < Number(settings.data.hedera_hbar_alert_threshold) : false;
  // An account id the mirror node no longer knows: testnet was reset.
  const lost = Boolean(account?.account_id) && state.ok && !balances;

  return (
    <>
      <PageHeader
        title="Hedera testnet"
        description={`Cuenta que emite "${TOKEN_NAME}" (token HTS propio, no es el USDT de Tether), paga los on-ramps con lo que mintea y recibe los off-ramps.`}
      />
      {!state.ok ? (
        <ErrorBox error={state.error} />
      ) : !account ? (
        <Card title="Cuenta">
          <p className="text-muted mb-3 text-sm">
            Todavía no hay cuenta. Se genera una clave ECDSA; la cuenta aparece cuando le llega HBAR a su dirección EVM.
          </p>
          <ActionForm action={createHederaKeyAction} submitLabel="Generar clave" />
        </Card>
      ) : (
        <div className="grid gap-4 lg:grid-cols-3">
          <Card title="Cuenta">
            {account.account_id ? (
              <a
                href={hashscan(`account/${account.account_id}`)}
                target="_blank"
                rel="noreferrer"
                className="text-brand font-mono text-sm hover:underline"
              >
                {account.account_id}
              </a>
            ) : (
              <p className="text-sm">Sin cuenta todavía.</p>
            )}
            <p className="text-muted mt-1 font-mono text-xs break-all">0x{account.evm_address}</p>
            {balances && (
              <ul className="mt-3 space-y-0.5 text-sm">
                <li className="flex justify-between">
                  <span>HBAR</span>
                  <span className="font-mono">{balances.hbar}</span>
                </li>
                {balances.usdtUnits !== null && (
                  <li className="flex justify-between">
                    <span>USDT en la treasury</span>
                    <span className="font-mono">{fromAssetUnits(balances.usdtUnits)}</span>
                  </li>
                )}
              </ul>
            )}
            {lowHbar && (
              <p className="mt-3 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
                Por debajo del umbral de {settings.ok ? settings.data.hedera_hbar_alert_threshold : '-'} HBAR. Con menos de{' '}
                {MIN_HBAR} HBAR los on-ramps responden not_ready.
              </p>
            )}
            {!account.account_id && (
              <div className="mt-3">
                <ActionForm action={resolveHederaAccountAction} submitLabel="Buscar cuenta" variant="secondary" />
              </div>
            )}
            {lost && (
              <div className="mt-3">
                <p className="mb-2 rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">
                  El mirror node no conoce {account.account_id}: testnet se reseteó. Retirá la cuenta y empezá de nuevo.
                </p>
                <ActionForm
                  action={retireHederaAccountAction}
                  submitLabel="Retirar cuenta"
                  variant="danger"
                  confirmMessage="La cuenta y su token quedan inactivos. ¿Continuar?"
                />
              </div>
            )}
          </Card>

          <Card title="HBAR para fees">
            <p className="text-sm">
              Cada pago, mint y la creación del token se pagan en HBAR. Cargá HBAR de testnet en{' '}
              <a className="text-brand underline" href={HBAR_FAUCET_URL} target="_blank" rel="noreferrer">
                portal.hedera.com
              </a>{' '}
              a {account.account_id ?? `0x${account.evm_address}`}.
            </p>
          </Card>

          <Card title="Token USDT">
            {account.token_id ? (
              <>
                <a
                  href={hashscan(`token/${account.token_id}`)}
                  target="_blank"
                  rel="noreferrer"
                  className="text-brand font-mono text-sm hover:underline"
                >
                  {account.token_id}
                </a>
                <p className="text-muted mt-2 text-xs">
                  Los on-ramps mintean solos un lote de {settings.ok ? settings.data.hedera_ramp.mint_batch : '-'} USDT cuando
                  la treasury se queda corta.
                </p>
                <div className="mt-3">
                  <ActionForm action={mintUsdtAction} submitLabel="Mintear" variant="secondary">
                    <Field label="USDT">
                      <input name="amount" required inputMode="decimal" className={inputClass} />
                    </Field>
                  </ActionForm>
                </div>
              </>
            ) : account.account_id && !lost ? (
              <>
                <p className="text-muted mb-3 text-sm">
                  6 decimales, supply infinito, sin claves de freeze, KYC, wipe ni pausa.
                </p>
                <ActionForm action={createUsdtTokenAction} submitLabel="Crear token" />
              </>
            ) : (
              <p className="text-muted text-sm">Primero la cuenta.</p>
            )}
          </Card>
        </div>
      )}

      <RampOrdersTable chain={RAMP_PAIRS.hedera.chain} orders={orders} />
    </>
  );
}
