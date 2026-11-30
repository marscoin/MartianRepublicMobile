// Keeping the phone's civic wallet in step with the Republic.
//
// The Republic can know an account by a newer civic address than the wallet
// this phone treats as civic: the identity was moved on another device, or by
// the Republic's records. When the phone holds the wallet for that newer
// address, it becomes the civic wallet and the old one is marked as moved.
// When it does not, nothing changes on the phone.
import { civicAddressOf, switchCivicWallet } from './wallet-move';

export const CIVIC_IDENTITY_URL = 'https://martianrepublic.org/api/civic/identity';
const ADDRESS = /^M[1-9A-HJ-NP-Za-km-z]{25,34}$/;

const addressOf = wallet => {
  try {
    return typeof wallet?._getExternalAddressByIndex === 'function' ? civicAddressOf(wallet) : null;
  } catch (_) {
    return null;
  }
};

/** The civic address the Republic has for the signed-in account, or null. */
export async function fetchAccountCivicAddress({ token, get }) {
  const response = await get(CIVIC_IDENTITY_URL, { headers: { Authorization: `Bearer ${token}` }, timeout: 15000 });
  const address = response?.data?.civic_address;
  return typeof address === 'string' && ADDRESS.test(address) ? address : null;
}

/**
 * What to do: { action: 'none' }, { action: 'switch', newWallet } when this
 * phone holds the wallet for the account's address, or { action: 'elsewhere',
 * address } when it does not.
 */
export function planCivicSync({ wallets, civicWallet, accountAddress }) {
  if (!civicWallet || typeof accountAddress !== 'string' || !ADDRESS.test(accountAddress)) return { action: 'none' };
  if (addressOf(civicWallet) === accountAddress) return { action: 'none' };
  const match = (wallets || []).find(wallet => wallet !== civicWallet && addressOf(wallet) === accountAddress);
  return match ? { action: 'switch', newWallet: match } : { action: 'elsewhere', address: accountAddress };
}

/** Apply the plan. The caller's saveToDisk refreshes the wallet list. */
export async function syncCivicWallet({ wallets, civicWallet, accountAddress, saveToDisk }) {
  const plan = planCivicSync({ wallets, civicWallet, accountAddress });
  if (plan.action === 'switch') {
    switchCivicWallet({ oldWallet: civicWallet, newWallet: plan.newWallet });
    await saveToDisk();
  }
  return plan;
}
