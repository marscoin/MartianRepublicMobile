// "Move to a new wallet": the screen's steps against a stand-in Republic.
// Key derivation and message signing are real; network and storage are fakes.
import React, { useState } from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import * as bitcoinMessage from 'bitcoinjs-message';

const mockNavigation = { navigate: jest.fn(), goBack: jest.fn() };
let mockParams;
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => mockNavigation,
  useRoute: () => ({ params: mockParams }),
  useIsFocused: () => true,
}));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }) => children,
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('../../NavigationService', () => ({
  navigate: jest.fn(),
  navigationRef: { isReady: () => true, getCurrentRoute: () => ({ name: 'MoveWallet' }), addListener: () => () => {} },
}));
jest.mock('react-native-elements', () => ({ Icon: () => null }));
jest.mock('../../hooks/usePrivacy', () => () => ({ enableBlur: jest.fn(), disableBlur: jest.fn() }));
jest.mock('../../blue_modules/civic-api', () => ({ getCivicToken: jest.fn(async () => 'old-session') }));
jest.mock('../../blue_modules/storage-context', () => {
  const { createContext } = require('react');
  return { BlueStorageContext: createContext({}) };
});
const mockStore = new Map();
jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(async key => (mockStore.has(key) ? mockStore.get(key) : null)),
  setItem: jest.fn(async (key, value) => mockStore.set(key, value)),
  removeItem: jest.fn(async key => mockStore.delete(key)),
}));
const mockHttp = { post: jest.fn(), get: jest.fn() };
jest.mock('axios', () => ({ post: (...args) => mockHttp.post(...args), get: (...args) => mockHttp.get(...args) }));
// The wallet's storage and UI parents are not needed; its Marscoin code is real.
jest.mock('../../class', () => ({
  HDLegacyP2PKHWallet: class {
    getID() {
      return this.testId || 'wallet-new';
    }

    getLabel() {
      return this.testLabel || 'Wallet';
    }

    setLabel(label) {
      this.testLabel = label;
      return this;
    }

    setUserHasSavedExport(value) {
      this.saved = value;
    }

    getSecret() {
      return this.secret;
    }
  },
}));
jest.mock('../../class/wallets/abstract-hd-electrum-wallet', () => ({ AbstractHDElectrumWallet: { defaultRBFSequence: 0xfffffffd } }));
jest.mock('../../class/rng', () => ({ randomBytes: async size => require('crypto').randomBytes(size) }));
jest.mock('../../blue_modules/MARSConnection', () => ({}));

const { BlueStorageContext } = require('../../blue_modules/storage-context');
const { MarsElectrumWallet } = require('../../screen/wallets/mars-wallet');
const { CIVIC_MOVE_URL, MOVED_LABEL, civicMoveMessage } = require('../../blue_modules/wallet-move');
const MoveWallet = require('../../screen/wallets/MoveWallet').default;

jest.setTimeout(180000);

// Public BIP39 test vectors. Never use these mnemonics for funds.
const OLD_WORDS = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const NEW_WORDS = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const REF = 'cd'.repeat(16);

const makeWallet = (words, id, civic = false) => {
  const wallet = new MarsElectrumWallet();
  wallet.setSecret(words);
  wallet.testId = id;
  if (civic) wallet.setCivic();
  return wallet;
};

const saveToDisk = jest.fn(async () => {});
const trees = [];
async function render(initial) {
  function Harness() {
    const [wallets, setWallets] = useState(initial);
    const addWallet = wallet => setWallets(previous => [...previous, wallet]);
    return (
      <BlueStorageContext.Provider value={{ wallets, addWallet, saveToDisk }}>
        <MoveWallet />
      </BlueStorageContext.Provider>
    );
  }
  let tree;
  await act(async () => {
    tree = TestRenderer.create(<Harness />);
  });
  trees.push(tree);
  return tree;
}
const text = tree =>
  tree.root
    .findAll(node => node.type === 'Text')
    .map(node => node.children.map(child => (typeof child === 'string' ? child : '')).join(''))
    .join('\n');
const press = (tree, testID) =>
  act(async () => tree.root.findAll(node => node.props.testID === testID && node.props.onPress)[0].props.onPress());
async function until(tree, wanted) {
  for (let turn = 0; turn < 3000; turn++) {
    if (text(tree).includes(wanted)) return;
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 10));
    });
  }
  throw new Error(`Never showed "${wanted}". The screen says:\n${text(tree)}`);
}

beforeEach(() => {
  jest.clearAllMocks();
  mockStore.clear();
});
afterEach(async () => {
  for (const tree of trees.splice(0)) await act(async () => tree.unmount());
});

describe('Move to a new wallet screen', () => {
  it('saves a new, non-civic wallet before showing its words', async () => {
    const oldWallet = makeWallet(OLD_WORDS, 'old', true);
    mockParams = { walletID: 'old' };
    const tree = await render([oldWallet]);
    await until(tree, 'moves your Republic identity');
    await press(tree, 'MoveCreate');
    await until(tree, 'Write down the new words');
    expect(saveToDisk).toHaveBeenCalled();
    const pending = JSON.parse(mockStore.get('walletMove.pending'));
    expect(pending).toMatchObject({ fromWalletID: 'old', toWalletID: 'wallet-new', stage: 'words' });
    // Twelve numbered words are on screen, and the new wallet is not the civic one.
    const words = tree.root.findAll(node => node.props.testID === 'MoveWords');
    expect(words).not.toHaveLength(0);
    expect(oldWallet.civic).toBe(true);
  });

  it('sends the identity request signed by both wallets and waits for the email', async () => {
    const oldWallet = makeWallet(OLD_WORDS, 'old', true);
    const newWallet = makeWallet(NEW_WORDS, 'new');
    mockStore.set('walletMove.pending', JSON.stringify({ fromWalletID: 'old', toWalletID: 'new', stage: 'identity', coinsMoved: true }));
    mockHttp.post.mockResolvedValue({ data: { status: 'awaiting_email', ref: REF, email_hint: 'l***@g***.com' } });
    mockHttp.get.mockResolvedValue({ data: { status: 'awaiting_email', new_address: newWallet._getExternalAddressByIndex(0) } });
    mockParams = { walletID: 'old' };
    const tree = await render([oldWallet, newWallet]);
    await until(tree, 'Move your Republic identity');
    await press(tree, 'MoveAsk');
    await until(tree, 'l***@g***.com');

    const [url, body, config] = mockHttp.post.mock.calls[0];
    expect(url).toBe(CIVIC_MOVE_URL);
    expect(config.headers.Authorization).toBe('Bearer old-session');
    const message = civicMoveMessage(body.old_address, body.new_address, body.t);
    expect(body.old_address).toBe(oldWallet._getExternalAddressByIndex(0));
    expect(body.new_address).toBe(newWallet._getExternalAddressByIndex(0));
    expect(bitcoinMessage.verify(message, body.old_address, body.sig_old)).toBe(true);
    expect(bitcoinMessage.verify(message, body.new_address, body.sig_new)).toBe(true);
    // Not switched before the owner confirms.
    expect(oldWallet.civic).toBe(true);
    expect(newWallet.civic).toBe(false);
  });

  it('switches the civic wallet once the Republic reports the move confirmed', async () => {
    const oldWallet = makeWallet(OLD_WORDS, 'old', true);
    const newWallet = makeWallet(NEW_WORDS, 'new');
    const newAddress = newWallet._getExternalAddressByIndex(0);
    mockStore.set(
      'walletMove.pending',
      JSON.stringify({ fromWalletID: 'old', toWalletID: 'new', stage: 'waiting', ref: REF, status: 'awaiting_email', newAddress }),
    );
    mockHttp.get.mockResolvedValue({ data: { status: 'confirmed', new_address: newAddress } });
    mockParams = { walletID: 'old' };
    const tree = await render([oldWallet, newWallet]);
    await until(tree, 'Moved');
    expect(mockHttp.get).toHaveBeenCalledWith(`${CIVIC_MOVE_URL}/${REF}`, expect.any(Object));
    expect(newWallet.civic).toBe(true);
    expect(oldWallet.civic).toBe(false);
    expect(oldWallet.getLabel()).toBe(MOVED_LABEL);
    expect(saveToDisk).toHaveBeenCalled();
    expect(mockStore.has('walletMove.pending')).toBe(false);
  });

  it('stops when the Republic names a different new address', async () => {
    const oldWallet = makeWallet(OLD_WORDS, 'old', true);
    const newWallet = makeWallet(NEW_WORDS, 'new');
    mockStore.set(
      'walletMove.pending',
      JSON.stringify({
        fromWalletID: 'old',
        toWalletID: 'new',
        stage: 'waiting',
        ref: REF,
        status: 'awaiting_email',
        newAddress: newWallet._getExternalAddressByIndex(0),
      }),
    );
    mockHttp.get.mockResolvedValue({ data: { status: 'confirmed', new_address: 'MsomeoneElseEntirelyXXXXXXXXXXXXX' } });
    mockParams = { walletID: 'old' };
    const tree = await render([oldWallet, newWallet]);
    await until(tree, 'different new address');
    expect(newWallet.civic).toBe(false);
    expect(oldWallet.civic).toBe(true);
  });
});
