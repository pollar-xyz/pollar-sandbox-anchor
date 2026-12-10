import { safeRead } from '@/lib/admin/action-result';
import { settingFields } from '@/lib/admin/settings-form';
import { db } from '@/lib/db';
import { MIN_HBAR } from '@/lib/hedera';
import { getSettings, type SettingKey } from '@/lib/settings';
import { saveSettingAction } from '@/app/admin/(panel)/actions';
import { SettingForm } from './setting-form';
import { Card, ErrorBox, formatDate, PageHeader } from './ui';

const META: Record<SettingKey, { title: string; description: string }> = {
  fees: {
    title: 'Comisiones y límites por operación',
    description: 'Lo que publica /info y se cobra en cada depósito o retiro. Comisión % sobre el monto.',
  },
  rates: {
    title: 'Tasas y spread',
    description: 'Unidades de cada asset por 1 USDC para las ofertas del DEX. Spread en puntos básicos.',
  },
  account_limits: {
    title: 'Límites diarios de depósito por cuenta',
    description: 'Lo que una cuenta Stellar puede depositar por asset y por día UTC. Los retiros no cuentan.',
  },
  auto_receive_seconds: {
    title: 'Auto-recepción de depósitos (segundos)',
    description: '0 la desactiva. Si no, el depósito se marca recibido esos segundos después de mostrar el ticket.',
  },
  expire_minutes: {
    title: 'Expiración (minutos)',
    description: 'Tiempo que una transacción espera al usuario antes de expirar.',
  },
  max_usdc_per_offer: {
    title: 'Máximo de USDC por oferta',
    description: 'Lo más que vende cada oferta del DEX. Es lo máximo que pueden sacar por par hasta que republiques.',
  },
  usdc_alert_threshold: {
    title: 'Umbral de alerta de USDC',
    description:
      'Por debajo de este saldo la página de liquidez avisa y un job pide 100 USDC a Sozu para la primera wallet de liquidez cada vez que se cumple el cooldown.',
  },
  solana_ramp: {
    title: 'Rampa en Solana devnet',
    description:
      'API REST /api/ramp/v1. Tasas en fiat por USDC; mínimos, máximos y comisión fija en fiat, comisión % sobre el monto en fiat. Tope diario: USDC que una wallet puede comprar por día UTC, sumando todas las monedas (las ventas no cuentan).',
  },
  solana_bridge: {
    title: 'Puente de USDC Stellar -> Solana (CCTP)',
    description:
      'Máximo por transferencia; USDC que siempre queda en Stellar para el DEX; y reposición automática: mueve auto_amount cuando el USDC libre de Solana baja de auto_below (auto_amount 0 la apaga).',
  },
  hedera_ramp: {
    title: 'Rampa en Hedera testnet',
    description:
      'API REST /api/ramp/v1 con chain hedera. Tasas en fiat por USDT; mínimos, máximos y comisión fija en fiat, comisión % sobre el monto en fiat. Tope diario: USDT que una cuenta puede comprar por día UTC (las ventas no cuentan). Lote de mint: lo que se mintea cuando la treasury se queda corta.',
  },
  hedera_hbar_alert_threshold: {
    title: 'Umbral de HBAR en Hedera',
    description: `HBAR de la cuenta por debajo del cual la página de Hedera avisa. Con menos de ${MIN_HBAR} HBAR los on-ramps responden not_ready.`,
  },
  solana_usdc_alert_threshold: {
    title: 'Umbral de USDC en Solana',
    description:
      'USDC libre (saldo menos on-ramps abiertos) por debajo del cual la página de Solana avisa y, con CIRCLE_API_KEY, se pide un drip a Circle.',
  },
};

/** The settings of one part of the sandbox, each in its own form. */
export async function SettingsPanel({ keys, description }: { keys: SettingKey[]; description: string }) {
  const [settings, rows] = await Promise.all([
    safeRead(getSettings),
    safeRead(() => db().setting.findMany({ select: { key: true, updated_at: true, updated_by: true } })),
  ]);
  const updates = rows.ok ? Object.fromEntries(rows.data.map((r) => [r.key, r])) : {};

  return (
    <>
      <PageHeader title="Configuración" description={description} />
      {!settings.ok ? (
        <ErrorBox error={settings.error} />
      ) : (
        <div className="flex flex-col gap-4">
          {keys.map((key) => {
            const update = updates[key];
            return (
              <Card key={key}>
                <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <h2 className="text-base font-semibold">{META[key].title}</h2>
                    <p className="text-muted text-sm">{META[key].description}</p>
                  </div>
                  <p className="text-muted text-xs">
                    {update ? `Editado por ${update.updated_by ?? '-'} el ${formatDate(update.updated_at)}` : 'Default'}
                  </p>
                </div>
                <SettingForm settingKey={key} fields={settingFields(key, settings.data[key])} action={saveSettingAction} />
              </Card>
            );
          })}
        </div>
      )}
    </>
  );
}
