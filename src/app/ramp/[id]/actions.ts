'use server';

import { redirect } from 'next/navigation';
import type { ActionState } from '@/components/anchor/action-form';
import { markReceived, RampError } from '@/lib/ramp/orders';

/** Anyone holding the ticket link can confirm its fake transfer: it moves no money of theirs. */
export async function simulateTransferAction(id: string, _prev: ActionState, _formData: FormData): Promise<ActionState> {
  try {
    await markReceived(id, 'user');
  } catch (err) {
    if (err instanceof RampError) return { error: err.message };
    console.error('[ramp] simulate transfer failed', err);
    return { error: 'Something went wrong. Try again in a moment.' };
  }
  redirect(`/ramp/${id}`);
}
