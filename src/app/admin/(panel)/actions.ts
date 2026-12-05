'use server';

import { type ActionResult, runAdminAction } from '@/lib/admin/action-result';
import { isSettingKey, parseSettingForm } from '@/lib/admin/settings-form';
import { isFiatCode } from '@/lib/assets';
import { AccountRole } from '@prisma/client';
import { listActiveAccounts } from '@/lib/accounts';
import {
  bootstrap,
  claimSozuUsdc,
  createLiquidityWallet,
  mintToLiquidity,
  publishOffers,
  rebootstrap,
  retireLiquidityWallet,
} from '@/lib/liquidity';
import { createTransfer } from '@/lib/cctp/transfers';
import {
  createHederaKey,
  createUsdtToken,
  getHederaAccount,
  isReady,
  mintUsdt,
  resolveAccount,
  retireHederaAccount,
} from '@/lib/hedera';
import { assetUnits, isAmount } from '@/lib/ramp/decimal';
import { failOrder, markReceived } from '@/lib/ramp/orders';
import { setSetting } from '@/lib/settings';
import { createSolanaAccount } from '@/lib/solana';
import { requestDrip } from '@/lib/solana/faucet';
import { expireStale, forceStatus, markDepositReceived } from '@/lib/sep24/transitions';
import { SEP24_STATUSES } from './statuses';

const AMOUNT = /^\d+(\.\d{1,7})?$/;

function text(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

export async function bootstrapAction(_prev: ActionResult | null, _formData: FormData): Promise<ActionResult> {
  return runAdminAction(async (admin) => {
    const accounts = await bootstrap(`admin:${admin.email}`);
    return accounts.length ? `Bootstrap listo: ${accounts.length} cuenta(s) creada(s).` : 'Bootstrap listo: no faltaba nada.';
  });
}

export async function rebootstrapAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAdminAction(async (admin) => {
    if (text(formData, 'confirm') !== 'RESET') return { ok: false, message: 'Escribí RESET para confirmar.' };
    const accounts = await rebootstrap(`admin:${admin.email}`);
    return `Re-bootstrap listo: nueva generación con ${accounts.length} cuenta(s).`;
  });
}

export async function createLiquidityWalletAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAdminAction(async (admin) => {
    const existing = await listActiveAccounts(AccountRole.LIQUIDITY);
    if (existing.length > 0 && text(formData, 'confirmExtra') !== 'on') {
      return { ok: false, message: 'Ya hay una wallet de liquidez. Marcá la casilla si igual querés otra.' };
    }
    const account = await createLiquidityWallet(`admin:${admin.email}`, text(formData, 'label') || undefined);
    return `Wallet creada: ${account.public_key}`;
  });
}

export async function mintAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAdminAction(async () => {
    const accountId = text(formData, 'accountId');
    const asset = text(formData, 'asset');
    const amount = text(formData, 'amount');
    if (!accountId) return { ok: false, message: 'Elegí una wallet.' };
    if (!isFiatCode(asset)) return { ok: false, message: 'Asset inválido.' };
    if (!AMOUNT.test(amount) || Number(amount) <= 0) return { ok: false, message: 'Monto inválido.' };
    const txHash = await mintToLiquidity(accountId, asset, amount);
    return `Emitidos ${amount} ${asset}. Tx: ${txHash}`;
  });
}

export async function sozuClaimAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAdminAction(async () => {
    const result = await claimSozuUsdc(text(formData, 'accountId'));
    if (result.ok) return `Recibidos ${result.amount} USDC${result.txHash ? `. Tx: ${result.txHash}` : ''}`;
    const next = result.nextAvailableAt ? ` Próximo intento: ${result.nextAvailableAt.toISOString()}` : '';
    return { ok: false, message: `Sozu rechazó el claim: ${result.reason}.${next}` };
  });
}

export async function retireLiquidityWalletAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAdminAction(async (admin) => {
    const fromId = text(formData, 'accountId');
    const toId = text(formData, 'targetId');
    if (!fromId || !toId) return { ok: false, message: 'Elegí la wallet de destino.' };
    if (text(formData, 'confirm') !== 'RETIRAR') return { ok: false, message: 'Escribí RETIRAR para confirmar.' };
    const { txHash } = await retireLiquidityWallet(fromId, toId, `admin:${admin.email}`);
    return txHash ? `Wallet retirada y fondos movidos. Tx: ${txHash}` : 'La wallet no existía on-chain: quedó retirada.';
  });
}

export async function publishOffersAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAdminAction(async () => {
    const offers = await publishOffers(text(formData, 'accountId') || undefined);
    return `Ofertas publicadas: ${offers.length}.`;
  });
}

export async function markDepositReceivedAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAdminAction(async (admin) => {
    const tx = await markDepositReceived(text(formData, 'id'), `admin:${admin.email}`);
    return `Depósito marcado como recibido. Estado: ${tx.status}.`;
  });
}

export async function forceStatusAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAdminAction(async (admin) => {
    const status = text(formData, 'status');
    const note = text(formData, 'note');
    if (!(SEP24_STATUSES as readonly string[]).includes(status)) return { ok: false, message: 'Estado inválido.' };
    if (!note) return { ok: false, message: 'La nota es obligatoria.' };
    const tx = await forceStatus(text(formData, 'id'), status, `admin:${admin.email}`, note);
    return `Estado forzado a ${tx.status}.`;
  });
}

export async function expireStaleAction(_prev: ActionResult | null, _formData: FormData): Promise<ActionResult> {
  return runAdminAction(async () => {
    const count = await expireStale();
    return `Transacciones expiradas: ${count}.`;
  });
}

export async function saveSettingAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAdminAction(async (admin) => {
    const key = text(formData, 'key');
    if (!isSettingKey(key)) return { ok: false, message: 'Configuración desconocida.' };
    const parsed = parseSettingForm(key, (name) => {
      const value = formData.get(name);
      return typeof value === 'string' ? value : null;
    });
    if (!parsed.ok) {
      const values = Object.fromEntries([...formData.entries()].filter((e): e is [string, string] => typeof e[1] === 'string'));
      return { ok: false, message: 'Revisá los campos marcados.', fieldErrors: parsed.errors, values };
    }
    await setSetting(key, parsed.value, admin.email);
    return 'Guardado.';
  });
}

export async function createSolanaWalletAction(_prev: ActionResult | null, _formData: FormData): Promise<ActionResult> {
  return runAdminAction(async () => {
    const account = await createSolanaAccount();
    return `Wallet de Solana creada: ${account.public_key}. Cargale SOL y USDC de devnet.`;
  });
}

export async function createHederaKeyAction(_prev: ActionResult | null, _formData: FormData): Promise<ActionResult> {
  return runAdminAction(async () => {
    const account = await createHederaKey();
    return `Clave creada. Mandale HBAR de testnet a 0x${account.evm_address} desde el faucet del portal para crear la cuenta.`;
  });
}

export async function resolveHederaAccountAction(_prev: ActionResult | null, _formData: FormData): Promise<ActionResult> {
  return runAdminAction(async () => {
    const account = await resolveAccount();
    if (!account) return { ok: false, message: 'No hay clave de Hedera.' };
    if (!account.account_id) return { ok: false, message: 'El mirror node todavía no muestra la cuenta. ¿Llegó el HBAR?' };
    return `Cuenta encontrada: ${account.account_id}.`;
  });
}

export async function createUsdtTokenAction(_prev: ActionResult | null, _formData: FormData): Promise<ActionResult> {
  return runAdminAction(async () => {
    const account = await createUsdtToken();
    return `Token creado: ${account.token_id}.`;
  });
}

export async function mintUsdtAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAdminAction(async () => {
    const amount = text(formData, 'amount');
    if (!isAmount(amount, 6)) return { ok: false, message: 'Monto inválido (hasta 6 decimales).' };
    const account = await getHederaAccount();
    if (!isReady(account)) return { ok: false, message: 'Falta la cuenta o el token.' };
    await mintUsdt(account, assetUnits(amount));
    return `Minteados ${amount} USDT en la treasury.`;
  });
}

export async function retireHederaAccountAction(_prev: ActionResult | null, _formData: FormData): Promise<ActionResult> {
  return runAdminAction(async () => {
    await retireHederaAccount();
    return 'Cuenta retirada. Generá una clave nueva y creá el token otra vez.';
  });
}

export async function requestDripAction(_prev: ActionResult | null, _formData: FormData): Promise<ActionResult> {
  return runAdminAction(async (admin) => {
    const result = await requestDrip(`admin:${admin.email}`);
    if (result.ok) return 'Circle aceptó el pedido: el USDC llega en unos segundos.';
    const next = result.nextAvailableAt ? ` Próximo intento: ${result.nextAvailableAt.toISOString()}` : '';
    return { ok: false, message: `No se pidió USDC: ${result.reason}.${next}` };
  });
}

export async function markRampReceivedAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAdminAction(async (admin) => {
    const order = await markReceived(text(formData, 'id'), `admin:${admin.email}`);
    return `Transferencia marcada como recibida. Estado: ${order.status}.`;
  });
}

export async function failRampOrderAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAdminAction(async (admin) => {
    const note = text(formData, 'note');
    if (!note) return { ok: false, message: 'La nota es obligatoria.' };
    const order = await failOrder(text(formData, 'id'), note, `admin:${admin.email}`);
    return `Orden marcada como ${order.status}.`;
  });
}

export async function bridgeFromStellarAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAdminAction(async (admin) => {
    const transfer = await createTransfer(text(formData, 'amount'), `admin:${admin.email}`);
    return `Transferencia creada (${transfer.amount.toFixed(6)} USDC). El job hace el approve y el burn en Stellar y el mint en Solana; tarda unos minutos.`;
  });
}
