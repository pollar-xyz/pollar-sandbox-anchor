/** Circle's attestation service for testnets. The sandbox only runs on testnets, so it never talks to iris-api. */
const IRIS_SANDBOX = 'https://iris-api-sandbox.circle.com';

export interface Attestation {
  message: string;
  attestation: string;
}

/**
 * The attestation of a burn on `domain`; null while it is pending or not indexed yet. Stellar hashes are indexed
 * without the 0x prefix, so both forms are tried.
 */
export async function fetchAttestation(domain: number, txHash: string): Promise<Attestation | null> {
  const candidates = txHash.startsWith('0x') ? [txHash.slice(2), txHash] : [txHash, `0x${txHash}`];
  for (const hash of candidates) {
    const res = await fetch(`${IRIS_SANDBOX}/v2/messages/${domain}?transactionHash=${hash}`, {
      cache: 'no-store',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) continue;
    const data = (await res.json()) as { messages?: { message?: string; attestation?: string; status?: string }[] };
    const found = data.messages?.[0];
    if (found?.status === 'complete' && found.message?.startsWith('0x') && found.attestation?.startsWith('0x'))
      return { message: found.message, attestation: found.attestation };
  }
  return null;
}
