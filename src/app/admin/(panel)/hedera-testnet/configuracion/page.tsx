import { requireAdmin } from '@/lib/admin/session';
import { SettingsPanel } from '@/app/admin/_components/settings-panel';

export default async function HederaSettingsPage() {
  await requireAdmin();
  return (
    <SettingsPanel
      description="Rampa REST en Hedera testnet. La auto-recepción y la expiración se comparten con SEP-24 y se editan allá."
      keys={['hedera_ramp', 'hedera_hbar_alert_threshold']}
    />
  );
}
