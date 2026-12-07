// The claims note: what the app accepts from the Republic, how it matches its
// own wallets on the phone, and how often it asks.
import { MarsElectrumWallet } from '../../screen/wallets/mars-wallet';
import {
  CLAIMS_NOTICE_URL,
  DEFAULT_MESSAGE,
  DEFAULT_TITLE,
  loadClaimsNotice,
  parseClaimsNotice,
  resetClaimsNoticeCache,
  walletIsAffected,
} from '../../blue_modules/claims-notice';

jest.mock('../../class', () => ({ HDLegacyP2PKHWallet: class {} }));
jest.mock('../../class/wallets/abstract-hd-electrum-wallet', () => ({
  AbstractHDElectrumWallet: { defaultRBFSequence: 0xfffffffd },
}));
jest.mock('../../blue_modules/MARSConnection', () => ({}));
jest.mock('../../class/rng', () => ({ randomBytes: async size => require('crypto').randomBytes(size) }));

jest.setTimeout(120000);

// Public BIP39 test vector. Never use this mnemonic for funds.
const WORDS = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const wallet = () => {
  const w = new MarsElectrumWallet();
  w.setSecret(WORDS);
  w.gap_limit = 20;
  w.next_free_address_index = 2;
  w.next_free_change_address_index = 1;
  return w;
};
const OTHER = 'MVsv5e9Wg6Ph3xqL43MEsjf7XL1a3X8KQJ';

describe('reading the notice', () => {
  it('shows nothing while claims are closed or the answer is odd', () => {
    expect(parseClaimsNotice(undefined)).toBeNull();
    expect(parseClaimsNotice({ open: false, url: 'https://martianrepublic.org/claims', addresses: [OTHER] })).toBeNull();
    expect(parseClaimsNotice({ open: 'true', url: 'https://martianrepublic.org/claims', addresses: [OTHER] })).toBeNull();
    expect(parseClaimsNotice({ open: true, addresses: [OTHER] })).toBeNull();
    expect(parseClaimsNotice({ open: true, url: 'https://evil.example/claims', addresses: [OTHER] })).toBeNull();
    expect(parseClaimsNotice({ open: true, url: 'https://martianrepublic.org.evil.example/', addresses: [OTHER] })).toBeNull();
    expect(parseClaimsNotice({ open: true, url: 'https://martianrepublic.org/claims', addresses: ['1BitcoinAddr', 42] })).toBeNull();
  });

  it('accepts an open notice, with sensible defaults and limits', () => {
    const notice = parseClaimsNotice({
      open: true,
      incident: '2026-11',
      url: 'https://martianrepublic.org/claims',
      addresses: [OTHER, 'junk'],
    });
    expect(notice.title).toBe(DEFAULT_TITLE);
    expect(notice.message).toBe(DEFAULT_MESSAGE);
    expect([...notice.addresses]).toEqual([OTHER]);
    const long = parseClaimsNotice({
      open: true,
      title: 'T'.repeat(500),
      message: 'M'.repeat(5000),
      url: 'https://martianrepublic.org/claims',
      addresses: [OTHER],
    });
    expect(long.title).toHaveLength(80);
    expect(long.message).toHaveLength(400);
  });
});

describe('matching the phone’s own wallets', () => {
  it('finds a receive or change address of the wallet, and nothing else', () => {
    const w = wallet();
    const open = addresses => parseClaimsNotice({ open: true, url: 'https://martianrepublic.org/claims', addresses });
    expect(walletIsAffected(w, open([w._getExternalAddressByIndex(0)]))).toBe(true);
    expect(walletIsAffected(w, open([w._getInternalAddressByIndex(0)]))).toBe(true);
    expect(walletIsAffected(w, open([OTHER]))).toBe(false);
    expect(walletIsAffected(w, null)).toBe(false);
    expect(walletIsAffected({}, open([OTHER]))).toBe(false);
  });
});

describe('asking the Republic', () => {
  beforeEach(() => resetClaimsNoticeCache());

  it('asks once an hour and shares one request between screens', async () => {
    const get = jest.fn(async () => ({ data: { open: true, url: 'https://martianrepublic.org/claims', addresses: [OTHER] } }));
    const [a, b] = await Promise.all([loadClaimsNotice({ get, now: 1000 }), loadClaimsNotice({ get, now: 1000 })]);
    expect(a).toBe(b);
    expect(get).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledWith(CLAIMS_NOTICE_URL, expect.any(Object));
    await loadClaimsNotice({ get, now: 1000 + 30 * 60 * 1000 });
    expect(get).toHaveBeenCalledTimes(1);
    await loadClaimsNotice({ get, now: 1000 + 61 * 60 * 1000 });
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('never opens a notice because the server could not be reached', async () => {
    const get = jest.fn(async () => {
      throw new Error('offline');
    });
    await expect(loadClaimsNotice({ get, now: 5 })).resolves.toBeNull();
  });

  it('closes the notice when the Republic closes it', async () => {
    const open = jest.fn(async () => ({ data: { open: true, url: 'https://martianrepublic.org/claims', addresses: [OTHER] } }));
    expect(await loadClaimsNotice({ get: open, now: 1 })).not.toBeNull();
    const closed = jest.fn(async () => ({ data: { open: false } }));
    expect(await loadClaimsNotice({ get: closed, now: 1 + 2 * 60 * 60 * 1000 })).toBeNull();
  });
});
