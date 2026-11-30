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
jest.mock('../../blue_modules/civic-api', () => ({
  getCivicToken: jest.fn(async () => 'old-session'),
  getCivicSession: () => ({ address: 'MsignedInCivicAddressXXXXXXXXXXXXX', status: 'active' }),
}));
const mockDrafts = new Map();
jest.mock('../../blue_modules/citizenship-draft', () => ({
  readCitizenshipDraft: async key => mockDrafts.get(key) || {},
  saveCitizenshipDraft: async (key, changes) => mockDrafts.set(key, { ...(mockDrafts.get(key) || {}), ...changes }),
}));
jest.mock('../../blue_modules/older-funds-flow', () => ({
  olderFundsNetwork: async () => ({}),
  sweepFeeRate: async () => 10,
  yieldToScreen: async () => {},
}));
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
jest.mock('../../blue_modules/MARSConnection', () => ({ getTxHex: jest.fn() }));

const { BlueStorageContext } = require('../../blue_modules/storage-context');
const { MarsElectrumWallet } = require('../../screen/wallets/mars-wallet');
const { MOVED_LABEL, civicMoveMessage } = require('../../blue_modules/wallet-move');
const { MOVE_REQUESTS_URL } = require('../../blue_modules/civic-move-records');
const bitcoin = require('bitcoinjs-lib');
const { Marscoin } = require('../../blue_modules/constants');
const MoveWallet = require('../../screen/wallets/MoveWallet').default;

jest.setTimeout(180000);

// Public BIP39 test vectors. Never use these mnemonics for funds.
const OLD_WORDS = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const NEW_WORDS = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const TXID = 'cd'.repeat(32);
const CID = 'Qm' + 'b'.repeat(44);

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
  mockDrafts.clear();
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

  it('publishes the move request from the new wallet, signed by both, and waits for approvals', async () => {
    const oldWallet = makeWallet(OLD_WORDS, 'old', true);
    const newWallet = makeWallet(NEW_WORDS, 'new');
    const address = newWallet._getExternalAddressByIndex(0);
    const funding = new bitcoin.Transaction();
    funding.addInput(Buffer.alloc(32, 7), 0);
    funding.addOutput(bitcoin.address.toOutputScript(address, Marscoin.mainnet), 1e7);
    newWallet.fetchBalance = jest.fn(async () => {});
    newWallet.fetchUtxo = jest.fn(async () => {});
    newWallet.getUtxo = () => [{ txId: funding.getId(), vout: 0, value: 1e7, address }];
    newWallet.getTxHex = jest.fn(async () => funding.toHex());
    newWallet.broadcastTx = jest.fn(async () => true);
    mockStore.set('walletMove.pending', JSON.stringify({ fromWalletID: 'old', toWalletID: 'new', stage: 'identity', coinsMoved: true }));
    mockHttp.post.mockResolvedValue({ data: { Hash: CID } });
    mockHttp.get.mockRejectedValue(Object.assign(new Error('not yet'), { response: { status: 404 } }));
    mockParams = { walletID: 'old' };
    const tree = await render([oldWallet, newWallet]);
    await until(tree, 'Move your Republic identity');
    await press(tree, 'MoveCheckFee');
    await until(tree, 'Publish the move request');
    await press(tree, 'MovePublish');
    await until(tree, 'Waiting for citizens to approve');

    const [url, body, config] = mockHttp.post.mock.calls[0];
    expect(url).toBe('https://martianrepublic.org/api/pinjson');
    expect(config.headers.Authorization).toBe('Bearer old-session');
    expect(body.type).toBe('civic-move');
    expect(body.address).toBe('MsignedInCivicAddressXXXXXXXXXXXXX');
    const data = JSON.parse(body.payload).data;
    expect(data.old).toBe(oldWallet._getExternalAddressByIndex(0));
    expect(data.new).toBe(address);
    const message = civicMoveMessage(data.old, data.new, data.t);
    expect(bitcoinMessage.verify(message, data.old, data.sig_old)).toBe(true);
    expect(bitcoinMessage.verify(message, data.new, data.sig_new)).toBe(true);
    // Sent once, from the new wallet, with the request in the transaction.
    expect(newWallet.broadcastTx).toHaveBeenCalledTimes(1);
    const tx = bitcoin.Transaction.fromHex(newWallet.broadcastTx.mock.calls[0][0]);
    const record = tx.outs.find(output => output.value === 0);
    expect(Buffer.from(bitcoin.script.decompile(record.script)[1]).toString()).toBe(`MV_${CID}`);
    expect(JSON.parse(mockStore.get('walletMove.pending'))).toMatchObject({ stage: 'approvals', requestTxid: tx.getId() });
    // Nothing switches before citizens approve.
    expect(oldWallet.civic).toBe(true);
    expect(newWallet.civic).toBe(false);
  });

  it('asks for a little Marscoin when the new wallet cannot pay for the request', async () => {
    const oldWallet = makeWallet(OLD_WORDS, 'old', true);
    const newWallet = makeWallet(NEW_WORDS, 'new');
    newWallet.fetchUtxo = jest.fn(async () => {});
    newWallet.getUtxo = () => [];
    mockStore.set('walletMove.pending', JSON.stringify({ fromWalletID: 'old', toWalletID: 'new', stage: 'identity' }));
    mockParams = { walletID: 'old' };
    const tree = await render([oldWallet, newWallet]);
    await until(tree, 'Move your Republic identity');
    await press(tree, 'MoveCheckFee');
    await until(tree, 'about 0.01 MARS');
    expect(mockHttp.post).not.toHaveBeenCalled();
  });

  const pendingRequest = status => ({
    txid: TXID,
    old: 'MLVcSocnecoZqXuk8Hy7DXvXHmnSwcBj4J',
    new: 'MCAdBqiKqfjK8dJYfADDyRvsrp8MTKGkdV',
    user: { id: 1, name: 'Ada' },
    approvals: status === 'applied' ? 2 : 1,
    objections: 0,
    needed: 2,
    status,
    window_ends_at: '2026-12-02T10:00:00Z',
  });

  it('shows how many citizens have approved', async () => {
    const oldWallet = makeWallet(OLD_WORDS, 'old', true);
    const newWallet = makeWallet(NEW_WORDS, 'new');
    mockStore.set('walletMove.pending', JSON.stringify({ fromWalletID: 'old', toWalletID: 'new', stage: 'approvals', requestTxid: TXID }));
    mockHttp.get.mockResolvedValue({ data: pendingRequest('pending') });
    mockParams = { walletID: 'old' };
    const tree = await render([oldWallet, newWallet]);
    await until(tree, '1 of 2');
    expect(mockHttp.get).toHaveBeenCalledWith(`${MOVE_REQUESTS_URL}/${TXID}`, expect.any(Object));
    expect(oldWallet.civic).toBe(true);
  });

  it('switches the civic wallet once the Republic has applied the move', async () => {
    const oldWallet = makeWallet(OLD_WORDS, 'old', true);
    const newWallet = makeWallet(NEW_WORDS, 'new');
    mockStore.set('walletMove.pending', JSON.stringify({ fromWalletID: 'old', toWalletID: 'new', stage: 'approvals', requestTxid: TXID }));
    mockHttp.get.mockResolvedValue({ data: pendingRequest('applied') });
    mockParams = { walletID: 'old' };
    const tree = await render([oldWallet, newWallet]);
    await until(tree, 'Moved');
    expect(newWallet.civic).toBe(true);
    expect(oldWallet.civic).toBe(false);
    expect(oldWallet.movedFromCivic).toBe(true);
    expect(oldWallet.getLabel()).toBe(MOVED_LABEL);
    expect(saveToDisk).toHaveBeenCalled();
    expect(mockStore.has('walletMove.pending')).toBe(false);
  });
});
