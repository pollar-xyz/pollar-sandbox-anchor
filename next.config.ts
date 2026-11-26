import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  output: 'standalone',
  // The parent folder holds other pnpm projects; pin the root so Next does not pick their lockfile.
  turbopack: { root: import.meta.dirname },
  outputFileTracingRoot: import.meta.dirname,
  serverExternalPackages: ['@stellar/stellar-sdk', 'pg'],
  async redirects() {
    // The admin moved under one prefix per product; old bookmarks land on the same page.
    return [
      { source: '/admin/liquidez', destination: '/admin/sep-24/liquidez', permanent: false },
      { source: '/admin/transacciones/:path*', destination: '/admin/sep-24/transacciones/:path*', permanent: false },
      { source: '/admin/configuracion', destination: '/admin/sep-24/configuracion', permanent: false },
      { source: '/admin/solana', destination: '/admin/solana-devnet', permanent: false },
    ];
  },
  async headers() {
    // SEP-1 requires the TOML to be readable cross-origin; SEP-10/24 clients are browser wallets too.
    const cors = [
      { key: 'Access-Control-Allow-Origin', value: '*' },
      { key: 'Access-Control-Allow-Headers', value: 'Authorization, Content-Type' },
      { key: 'Access-Control-Allow-Methods', value: 'GET, POST, OPTIONS' },
    ];
    return [
      { source: '/.well-known/stellar.toml', headers: cors },
      { source: '/auth', headers: cors },
      { source: '/transfer24/:path*', headers: cors },
    ];
  },
};

export default nextConfig;
