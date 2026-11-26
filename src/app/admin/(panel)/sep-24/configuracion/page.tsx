import { requireAdmin } from '@/lib/admin/session';
import { SettingsPanel } from '@/app/admin/_components/settings-panel';

export default async function Sep24SettingsPage() {
  await requireAdmin();
  return (
    <SettingsPanel
      description="Anchor SEP-24 en Stellar testnet. Los valores que no se tocaron usan el default."
      keys={[
        'fees',
        'account_limits',
        'rates',
        'max_usdc_per_offer',
        'usdc_alert_threshold',
        'auto_receive_seconds',
        'expire_minutes',
      ]}
    />
  );
}
