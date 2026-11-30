// The claims note.
//
// After coins taken in a theft are recovered, the Republic publishes a notice:
// whether claims are open, which addresses were emptied, and where to file a
// claim. The app compares those addresses with its own wallets on the phone,
// so it never tells anyone which addresses it holds. While the notice is
// closed, or cannot be read, nothing is shown.
export const CLAIMS_NOTICE_URL = 'https://martianrepublic.org/api/claims/notice';
const ALLOWED_PREFIX = 'https://martianrepublic.org/';
const MAX_ADDRESSES = 5000;
const REFRESH_MS = 60 * 60 * 1000;
const ADDRESS = /^M[1-9A-HJ-NP-Za-km-z]{25,34}$/;

export const DEFAULT_TITLE = 'This wallet was affected by a theft';
export const DEFAULT_MESSAGE =
  'Coins taken from this wallet have been recovered. File a claim with the Marscoin Foundation to have them returned to your new wallet.';

const text = (value, max, fallback) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : fallback);

/** A notice the app may act on, or null. Anything unexpected means "closed". */
export function parseClaimsNotice(data) {
  if (!data || data.open !== true) return null;
  const url = typeof data.url === 'string' && data.url.startsWith(ALLOWED_PREFIX) && data.url.length < 300 ? data.url : null;
  if (!url || /\s/.test(url)) return null;
  const addresses = Array.isArray(data.addresses)
    ? data.addresses.filter(address => typeof address === 'string' && ADDRESS.test(address)).slice(0, MAX_ADDRESSES)
    : [];
  if (!addresses.length) return null;
  return {
    incident: text(data.incident, 20, ''),
    title: text(data.title, 80, DEFAULT_TITLE),
    message: text(data.message, 400, DEFAULT_MESSAGE),
    url,
    addresses: new Set(addresses),
  };
}

// Every address the wallet has handed out (receive and change), plus its gap.
function ownAddresses(wallet) {
  const owned = new Set();
  if (typeof wallet._getExternalAddressByIndex !== 'function') return owned;
  const gap = Number(wallet.gap_limit) || 20;
  const receive = (Number(wallet.next_free_address_index) || 0) + gap;
  const change = (Number(wallet.next_free_change_address_index) || 0) + gap;
  for (let index = 0; index < receive; index++) owned.add(wallet._getExternalAddressByIndex(index));
  if (typeof wallet._getInternalAddressByIndex === 'function') {
    for (let index = 0; index < change; index++) owned.add(wallet._getInternalAddressByIndex(index));
  }
  return owned;
}

/** Whether any address of this wallet is on the notice. Never throws. */
export function walletIsAffected(wallet, notice) {
  if (!notice || !wallet) return false;
  try {
    for (const address of ownAddresses(wallet)) if (notice.addresses.has(address)) return true;
  } catch (_) {
    return false;
  }
  return false;
}

let cache = { at: 0, notice: null, pending: null };

/** The current notice, read at most once an hour. A failed read shows nothing new. */
export function loadClaimsNotice({ get, now = Date.now() }) {
  if (cache.pending) return cache.pending;
  if (cache.at && now - cache.at < REFRESH_MS) return Promise.resolve(cache.notice);
  cache.pending = (async () => {
    try {
      const response = await get(CLAIMS_NOTICE_URL, { timeout: 10000 });
      cache.notice = parseClaimsNotice(response?.data);
    } catch (_) {
      // Keep what was known; an unreachable server never opens a notice.
    }
    cache.at = now;
    cache.pending = null;
    return cache.notice;
  })();
  return cache.pending;
}

export const resetClaimsNoticeCache = () => {
  cache = { at: 0, notice: null, pending: null };
};
