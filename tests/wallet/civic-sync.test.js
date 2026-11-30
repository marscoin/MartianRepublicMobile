// Keeping the phone's civic wallet in step with the Republic, and the civic
// session's answer when the Republic says the identity has moved.
import { MarsElectrumWallet } from '../../screen/wallets/mars-wallet';
import { CIVIC_IDENTITY_URL, fetchAccountCivicAddress, planCivicSync, syncCivicWallet } from '../../blue_modules/civic-sync';
import { CIVIC_LABEL, MOVED_LABEL } from '../../blue_modules/wallet-move';
import { createCivicSessionManager } from '../../blue_modules/civic-session-manager';

jest.mock('../../class', () => ({ HDLegacyP2PKHWallet: class {} }));
jest.mock('../../class/wallets/abstract-hd-electrum-wallet', () => ({
  AbstractHDElectrumWallet: { defaultRBFSequence: 0xfffffffd },
}));
jest.mock('../../blue_modules/MARSConnection', () => ({}));
jest.mock('../../class/rng', () => ({ randomBytes: async size => require('crypto').randomBytes(size) }));

jest.setTimeout(120000);

// Public BIP39 test vectors. Never use these mnemonics for funds.
const OLD_WORDS = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const NEW_WORDS = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const walletFrom = (words, civic = false) => {
  const wallet = new MarsElectrumWallet();
  wallet.setSecret(words);
  wallet.setLabel = function (label) {
    this.label = label;
    return this;
  };
  if (civic) wallet.setCivic();
  return wallet;
};
const OTHER = 'MVsv5e9Wg6Ph3xqL43MEsjf7XL1a3X8KQJ';

describe('planning the civic sync', () => {
  it('does nothing when the phone already matches the Republic', () => {
    const civic = walletFrom(OLD_WORDS, true);
    expect(planCivicSync({ wallets: [civic], civicWallet: civic, accountAddress: civic._getExternalAddressByIndex(0) })).toEqual({
      action: 'none',
    });
  });

  it('switches to the wallet on this phone that holds the account’s new address', () => {
    const civic = walletFrom(OLD_WORDS, true);
    const fresh = walletFrom(NEW_WORDS);
    const plan = planCivicSync({ wallets: [civic, fresh], civicWallet: civic, accountAddress: fresh._getExternalAddressByIndex(0) });
    expect(plan.action).toBe('switch');
    expect(plan.newWallet).toBe(fresh);
  });

  it('only notes it when the new address is in a wallet this phone does not have', () => {
    const civic = walletFrom(OLD_WORDS, true);
    expect(planCivicSync({ wallets: [civic], civicWallet: civic, accountAddress: OTHER })).toEqual({ action: 'elsewhere', address: OTHER });
  });

  it('ignores answers that are not Marscoin addresses, and phones without a civic wallet', () => {
    const civic = walletFrom(OLD_WORDS, true);
    expect(planCivicSync({ wallets: [civic], civicWallet: civic, accountAddress: '1BitcoinAddress' })).toEqual({ action: 'none' });
    expect(planCivicSync({ wallets: [civic], civicWallet: null, accountAddress: OTHER })).toEqual({ action: 'none' });
  });

  it('applies a switch, marks the old wallet and saves', async () => {
    const civic = walletFrom(OLD_WORDS, true);
    const fresh = walletFrom(NEW_WORDS);
    const saveToDisk = jest.fn(async () => {});
    await syncCivicWallet({ wallets: [civic, fresh], civicWallet: civic, accountAddress: fresh._getExternalAddressByIndex(0), saveToDisk });
    expect(fresh.civic).toBe(true);
    expect(fresh.label).toBe(CIVIC_LABEL);
    expect(civic.civic).toBe(false);
    expect(civic.label).toBe(MOVED_LABEL);
    expect(saveToDisk).toHaveBeenCalledTimes(1);
  });

  it('asks the Republic with the session and accepts only an address', async () => {
    const get = jest.fn(async () => ({ data: { civic_address: OTHER } }));
    await expect(fetchAccountCivicAddress({ token: 'tok', get })).resolves.toBe(OTHER);
    expect(get).toHaveBeenCalledWith(CIVIC_IDENTITY_URL, expect.objectContaining({ headers: { Authorization: 'Bearer tok' } }));
    const odd = jest.fn(async () => ({ data: { civic_address: '<script>' } }));
    await expect(fetchAccountCivicAddress({ token: 'tok', get: odd })).resolves.toBeNull();
  });
});

describe('the civic session when the identity has moved', () => {
  it('reports the new address instead of opening a session', async () => {
    const data = new Map([['Mold', 'stale']]);
    const storage = {
      read: jest.fn(async () => null),
      write: jest.fn(async (address, token) => data.set(address, token)),
      remove: jest.fn(async address => data.delete(address)),
    };
    const session = createCivicSessionManager({ storage, authenticate: jest.fn(async () => ({ moved_to: OTHER })) });
    session.configure({ getID: () => 'Mold', _getExternalAddressByIndex: () => 'Mold' });
    await expect(session.getToken()).rejects.toThrow('moved to another wallet');
    expect(session.getSnapshot()).toEqual({ address: 'Mold', status: 'moved', movedTo: OTHER });
    expect(storage.remove).toHaveBeenCalledWith('Mold');
    expect(storage.write).not.toHaveBeenCalled();
  });
});
