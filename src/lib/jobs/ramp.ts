import type { RampChain } from '../ramp/pairs';
import { expireOrders, markReceived, onrampsAwaitingTransfer, RampError } from '../ramp/orders';
import { getSettings } from '../settings';

/**
 * Expires stale orders and, with auto-receive on, confirms the transfer of this chain's on-ramps that waited long
 * enough. Expiry covers every chain, so it still runs while another chain's job is down.
 */
export async function sweepRamp(chain: RampChain): Promise<void> {
  await expireOrders();
  const { auto_receive_seconds: seconds } = await getSettings();
  if (seconds <= 0) return;
  for (const id of await onrampsAwaitingTransfer(chain, seconds)) {
    await markReceived(id, 'system').catch((err) => {
      if (!(err instanceof RampError)) throw err;
    });
  }
}
