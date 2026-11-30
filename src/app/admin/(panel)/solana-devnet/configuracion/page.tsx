import { requireAdmin } from '@/lib/admin/session';
import { SettingsPanel } from '@/app/admin/_components/settings-panel';

export default async function SolanaSettingsPage() {
  await requireAdmin();
  return (
    <SettingsPanel
      description="Rampa REST en Solana devnet. La auto-recepción y la expiración se comparten con SEP-24 y se editan allá."
      keys={['solana_ramp', 'solana_usdc_alert_threshold', 'solana_bridge']}
    />
  );
}
