'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

const SECTIONS = [
  {
    title: 'SEP-24 (Stellar)',
    links: [
      { href: '/admin/sep-24', label: 'Estado', exact: true },
      { href: '/admin/sep-24/liquidez', label: 'Liquidez' },
      { href: '/admin/sep-24/transacciones', label: 'Transacciones' },
      { href: '/admin/sep-24/configuracion', label: 'Configuración' },
    ],
  },
  {
    title: 'Solana devnet',
    links: [
      { href: '/admin/solana-devnet', label: 'Wallet y órdenes', exact: true },
      { href: '/admin/solana-devnet/configuracion', label: 'Configuración' },
    ],
  },
  {
    title: 'Hedera testnet',
    links: [
      { href: '/admin/hedera-testnet', label: 'Cuenta y órdenes', exact: true },
      { href: '/admin/hedera-testnet/configuracion', label: 'Configuración' },
    ],
  },
];

export function AdminNav() {
  const pathname = usePathname();
  return (
    <nav className="flex gap-4 overflow-x-auto md:flex-col">
      {SECTIONS.map(({ title, links }) => (
        <div key={title} className="flex shrink-0 gap-1 md:flex-col">
          <p className="text-muted hidden px-3 pt-1 text-xs font-semibold tracking-wide uppercase md:block">{title}</p>
          {links.map(({ href, label, exact }) => {
            const active = exact ? pathname === href : pathname.startsWith(href);
            return (
              <Link
                key={href}
                href={href}
                className={`rounded-md px-3 py-2 text-sm font-medium whitespace-nowrap ${
                  active ? 'bg-info-bg text-brand' : 'text-ink hover:bg-canvas'
                }`}
              >
                {label}
              </Link>
            );
          })}
        </div>
      ))}
    </nav>
  );
}
