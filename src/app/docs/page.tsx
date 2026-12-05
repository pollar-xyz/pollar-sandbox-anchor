import type { Metadata } from 'next';
import { FIAT_CODES } from '@/lib/assets';
import { SiteHeader } from '@/components/anchor/shell';
import { magicAmounts } from '@/lib/magic';
import { RAMP_FIATS } from '@/lib/ramp/fiat';
import { RAMP_PAIRS } from '@/lib/ramp/pairs';
import { DEFAULT_SETTINGS } from '@/lib/settings';

export const metadata: Metadata = { title: 'Docs - Pollar Sandbox Anchor' };

const HOST = 'https://sandbox-anchor.pollar.xyz';

function Code({ children }: { children: React.ReactNode }) {
  return <code className="rounded bg-slate-100 px-1.5 py-0.5 text-[0.9em]">{children}</code>;
}

function Section({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return (
    <section id={id} className="mt-12 scroll-mt-16">
      <h2 className="text-xl font-semibold">{title}</h2>
      <div className="mt-3 space-y-3 leading-relaxed">{children}</div>
    </section>
  );
}

export default function DocsPage() {
  const fees = DEFAULT_SETTINGS.fees;
  return (
    <>
      <SiteHeader />
      <main className="mx-auto max-w-3xl px-4 py-12 text-[15px]">
        <h1 className="text-3xl font-bold">Pollar Sandbox Anchor</h1>
        <p className="text-muted mt-3">
          A public Stellar <strong>testnet</strong> anchor for <Code>ARS</Code>, <Code>PEN</Code>, <Code>COP</Code> and{' '}
          <Code>BOB</Code>. It speaks SEP-1, SEP-10 and SEP-24 with the same endpoints, fields, statuses and fees as a real
          Latin American fiat anchor, so you can build and test on-ramps and off-ramps end to end. No real money moves and no
          real KYC is required. It is not affiliated with any real anchor.
        </p>

        <nav className="mt-6 flex flex-wrap gap-3 text-sm">
          {[
            ['quickstart', 'Quickstart'],
            ['endpoints', 'Endpoints'],
            ['statuses', 'Statuses'],
            ['magic', 'Magic amounts'],
            ['usdc', 'Testnet USDC'],
            ['limits', 'Fees and limits'],
            ['solana', 'Solana devnet (REST)'],
            ['hedera', 'Hedera testnet (REST)'],
          ].map(([id, label]) => (
            <a key={id} href={`#${id}`} className="text-brand underline">
              {label}
            </a>
          ))}
          <a href="/openapi.yaml" className="text-brand underline">
            OpenAPI
          </a>
        </nav>

        <Section id="quickstart" title="Quickstart">
          <ol className="list-decimal space-y-2 pl-6">
            <li>
              Create and fund a testnet account (friendbot) and add a trustline to <Code>ARS</Code>, <Code>PEN</Code>,{' '}
              <Code>COP</Code> or <Code>BOB</Code>. The issuers are listed in{' '}
              <a className="text-brand underline" href="/.well-known/stellar.toml">
                stellar.toml
              </a>
              .
            </li>
            <li>
              Authenticate with SEP-10: <Code>GET /auth?account=G...</Code>, sign the challenge, <Code>POST /auth</Code> to get
              a JWT.
            </li>
            <li>
              Start a deposit or withdrawal: <Code>POST /transfer24/transactions/deposit/interactive</Code> with{' '}
              <Code>{'{ "asset_code": "ARS" }'}</Code>. Open the returned <Code>url</Code> in a new tab.
            </li>
            <li>
              Poll <Code>GET /transfer24/transaction?id=...</Code> until the status is terminal. For withdrawals, send the asset
              to <Code>withdraw_anchor_account</Code> with the hash memo once it appears.
            </li>
          </ol>
          <p>
            In a deposit, the hosted page shows a bank ticket with a fake account. Press{' '}
            <strong>Simular transferencia recibida</strong> and the anchor pays the asset to your account on-chain.
          </p>
          <p>
            Any SEP-24 wallet works, for example{' '}
            <a className="text-brand underline" href="https://demo-wallet.stellar.org">
              demo-wallet.stellar.org
            </a>{' '}
            with home domain <Code>sandbox-anchor.pollar.xyz</Code>.
          </p>
        </Section>

        <Section id="endpoints" title="Endpoints">
          <ul className="list-disc space-y-1 pl-6">
            <li>
              <Code>GET {HOST}/.well-known/stellar.toml</Code> (SEP-1)
            </li>
            <li>
              <Code>GET|POST {HOST}/auth</Code> (SEP-10)
            </li>
            <li>
              <Code>GET {HOST}/transfer24/info</Code>
            </li>
            <li>
              <Code>POST {HOST}/transfer24/transactions/deposit/interactive</Code>
            </li>
            <li>
              <Code>POST {HOST}/transfer24/transactions/withdraw/interactive</Code>
            </li>
            <li>
              <Code>GET {HOST}/transfer24/transaction?id=</Code>
            </li>
            <li>
              <Code>GET {HOST}/transfer24/transactions?asset_code=</Code>
            </li>
          </ul>
          <p>
            Full reference:{' '}
            <a className="text-brand underline" href="/openapi.yaml">
              openapi.yaml
            </a>
            .
          </p>
        </Section>

        <Section id="statuses" title="Statuses">
          <p>
            Deposit and withdrawal: <Code>incomplete</Code> then <Code>pending_user_transfer_start</Code> then{' '}
            <Code>pending_anchor</Code> then <Code>completed</Code>. Failures end in <Code>error</Code>, <Code>refunded</Code>,{' '}
            <Code>expired</Code>, <Code>too_small</Code>, <Code>too_large</Code> or <Code>no_market</Code>.
          </p>
          <p>
            A withdrawal only shows <Code>withdraw_anchor_account</Code> and <Code>withdraw_memo</Code> after the user submits
            the hosted form. Pay exactly <Code>amount_in</Code> with that memo.
          </p>
          <p>Transactions waiting on the user expire after {DEFAULT_SETTINGS.expire_minutes} minutes by default.</p>
        </Section>

        <Section id="magic" title="Magic amounts">
          <p>
            The cents of the amount you enter in the hosted form force an outcome, for any asset and any amount inside its
            limits. Any other cents complete normally.
          </p>
          <table className="w-full border-collapse text-left text-sm">
            <thead>
              <tr className="border-b">
                <th className="py-2">Ends in</th>
                <th className="py-2">Examples</th>
                <th className="py-2">Final status</th>
              </tr>
            </thead>
            <tbody>
              {magicAmounts('ARS').map(({ cents, status }) => (
                <tr key={cents} className="border-b border-slate-100">
                  <td className="py-2">
                    <Code>.{cents}</Code>
                  </td>
                  <td className="py-2">
                    {FIAT_CODES.map((code) => (
                      <Code key={code}>{`${magicAmounts(code).find((m) => m.cents === cents)!.example} ${code}`}</Code>
                    )).reduce((acc: React.ReactNode[], el, i) => (i ? [...acc, ' ', el] : [el]), [])}
                  </td>
                  <td className="py-2">
                    <Code>{status}</Code>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>

        <Section id="usdc" title="Testnet USDC">
          <p>
            The sandbox keeps DEX offers between ARS, PEN, COP, BOB, XLM and Circle&apos;s testnet USDC (
            <Code>USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5</Code>), so path payments like ARS to USDC work
            on testnet. To get testnet USDC for your own account use the{' '}
            <a className="text-brand underline" href="https://faucet.sozu.capital">
              Sozu faucet
            </a>{' '}
            or{' '}
            <a className="text-brand underline" href="https://faucet.circle.com">
              Circle&apos;s faucet
            </a>
            .
          </p>
        </Section>

        <Section id="limits" title="Fees and limits">
          <table className="w-full border-collapse text-left text-sm">
            <thead>
              <tr className="border-b">
                <th className="py-2">Asset</th>
                <th className="py-2">Operation</th>
                <th className="py-2">Min</th>
                <th className="py-2">Max</th>
                <th className="py-2">Fee</th>
              </tr>
            </thead>
            <tbody>
              {FIAT_CODES.flatMap((asset) =>
                (['deposit', 'withdraw'] as const).map((op) => {
                  const f = fees[asset][op];
                  return (
                    <tr key={`${asset}-${op}`} className="border-b border-slate-100">
                      <td className="py-2">{asset}</td>
                      <td className="py-2">{op}</td>
                      <td className="py-2">{f.min}</td>
                      <td className="py-2">{f.max}</td>
                      <td className="py-2">
                        {f.fee_fixed} + {f.fee_percent}%
                      </td>
                    </tr>
                  );
                }),
              )}
            </tbody>
          </table>
          <p className="text-muted">
            Live values are always in <Code>/transfer24/info</Code>. A public sandbox also applies a daily deposit cap per
            account (withdrawals do not count) and rate limits per IP.
          </p>
        </Section>

        <Section id="solana" title="Solana devnet (REST API)">
          <p>
            The sandbox also buys and sells Circle&apos;s devnet USDC (<Code>4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU</Code>
            ) on <strong>Solana devnet</strong>, against{' '}
            {RAMP_FIATS.map((c, i) => (
              <span key={c}>
                {i ? ', ' : ''}
                <Code>{c}</Code>
              </span>
            ))}{' '}
            by a simulated bank transfer. It is a small REST API, not SEP-24: a Solana wallet has no Stellar account to sign
            SEP-10 with. Pollar uses it for the ramps of its Test mode apps on Solana. Every call except <Code>/info</Code>{' '}
            takes <Code>Authorization: Bearer &lt;api key&gt;</Code>; keys are issued by Pollar.
          </p>
          <ul className="list-disc space-y-1 pl-6">
            <li>
              <Code>GET {HOST}/api/ramp/v1/info</Code>: rates, limits, fees and the USDC available right now.
            </li>
            <li>
              <Code>POST /api/ramp/v1/quotes</Code> with <Code>direction</Code> (<Code>onramp</Code> or <Code>offramp</Code>),{' '}
              <Code>fiat</Code>, <Code>amount</Code> and <Code>denomination</Code> (<Code>fiat</Code> or <Code>crypto</Code>).
            </li>
            <li>
              <Code>POST /api/ramp/v1/orders</Code>: the same fields plus <Code>wallet</Code> (the Solana address),{' '}
              <Code>idempotency_key</Code> and, for an off-ramp, <Code>payee</Code> (<Code>holder</Code>,{' '}
              <Code>bank_account</Code>).
            </li>
            <li>
              <Code>GET /api/ramp/v1/orders/&#123;id&#125;</Code>: the order and its status;{' '}
              <Code>GET /api/ramp/v1/orders?idempotency_key=...</Code> finds the order a lost POST created.
            </li>
          </ul>
          <p>
            <strong>On-ramp</strong>: <Code>awaiting_transfer</Code> → <Code>received</Code> → <Code>paying</Code> →{' '}
            <Code>completed</Code>. The order carries a bank ticket and a <Code>link</Code> to a page with a &quot;Simulate
            transfer&quot; button; the USDC then goes to the wallet, creating its token account if needed.
          </p>
          <p>
            <strong>Off-ramp</strong>: <Code>awaiting_funds</Code> → <Code>funded</Code> → <Code>completed</Code>. Send the
            exact USDC amount to <Code>deposit.address</Code> with <Code>deposit.memo</Code> as an SPL memo. A payment that
            arrives after the order ended is sent back.
          </p>
          <p>
            Any open order may end in <Code>error</Code>, <Code>refunded</Code> or <Code>expired</Code>. Magic amounts work here
            too, on the amount the user pays: the fiat cents of an on-ramp and the USDC cents of an off-ramp (for example{' '}
            <Code>5.13</Code> USDC ends in <Code>error</Code>). <Code>too_small</Code>, <Code>too_large</Code> and{' '}
            <Code>no_market</Code> refuse the order when it is created. When the sandbox has no USDC to pay an on-ramp, the
            order is refused with <Code>no_liquidity</Code>; off-ramps keep working. Buys are capped at 5 USDC per order and 20
            USDC per wallet a day; sales go up to 100 USDC.
          </p>
        </Section>

        <Section id="hedera" title="Hedera testnet (REST API)">
          <p>
            The same REST API buys and sells <strong>USDT on Hedera testnet</strong> against{' '}
            {RAMP_PAIRS.hedera.fiats.map((c, i) => (
              <span key={c}>
                {i ? ' and ' : ''}
                <Code>{c}</Code>
              </span>
            ))}
            . Send <Code>chain: &quot;hedera&quot;</Code> and <Code>asset: &quot;USDT&quot;</Code> in quotes and orders; without
            them a request means Solana USDC. Tether issues no USDT on Hedera testnet, so this USDT is an HTS token the sandbox
            issues itself, &quot;Pollar Sandbox USDT&quot; (6 decimals, no value): its token id is in <Code>/info</Code>, under{' '}
            <Code>assets</Code>. A testnet reset gives it a new id, so read it from there instead of hard-coding it.
          </p>
          <ul className="list-disc space-y-1 pl-6">
            <li>
              <Code>wallet</Code> is a Hedera account id, <Code>0.0.N</Code> (a checksum suffix is accepted). EVM addresses are
              refused.
            </li>
            <li>
              An on-ramp needs an account that can receive the token: associated with it, or created with unlimited automatic
              associations (<Code>max_automatic_token_associations = -1</Code>). Otherwise the order is refused with{' '}
              <Code>not_associated</Code> and the token id in <Code>details</Code>.
            </li>
            <li>
              Off-ramp: send the exact USDT amount to <Code>deposit.address</Code> (the sandbox&apos;s <Code>0.0.N</Code>) with{' '}
              <Code>deposit.memo</Code> as the transaction memo.
            </li>
            <li>
              <Code>tx_signature</Code> and <Code>refund_signature</Code> hold Hedera transaction ids (
              <Code>0.0.X@seconds.nanos</Code>).
            </li>
          </ul>
          <p>
            Statuses and magic amounts are the same as on Solana. The sandbox mints the USDT it pays, so a buy is never refused
            for liquidity (<Code>available</Code> is <Code>null</Code>). Buys go up to 10 USD per order and 50 USDT per account
            a day; sales up to 100 USD.
          </p>
        </Section>
      </main>
    </>
  );
}
