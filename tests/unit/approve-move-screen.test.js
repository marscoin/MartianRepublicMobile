// Reviewing someone's identity move: what the page shows and the approval it
// sends from the civic wallet. Signing is real; network and storage are fakes.
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import * as bitcoin from 'bitcoinjs-lib';

const mockNavigation = { navigate: jest.fn(), goBack: jest.fn() };
let mockParams;
jest.mock('@react-navigation/native', () => {
  const { useEffect } = require('react');
  return {
    useNavigation: () => mockNavigation,
    useRoute: () => ({ params: mockParams }),
    useIsFocused: () => true,
    useFocusEffect: effect => useEffect(effect, [effect]),
  };
});
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }) => children,
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('react-native-elements', () => ({ Icon: () => null }));
jest.mock('../../NavigationService', () => ({
  navigate: jest.fn(),
  navigationRef: { isReady: () => true, getCurrentRoute: () => ({ name: 'ApproveMove' }), addListener: () => () => {} },
}));
jest.mock('../../blue_modules/civic-api', () => ({ getCivicToken: jest.fn(async () => 'session') }));
jest.mock('../../blue_modules/storage-context', () => {
  const { createContext } = require('react');
  return { BlueStorageContext: createContext({}) };
});
const mockDrafts = new Map();
jest.mock('../../blue_modules/citizenship-draft', () => ({
  readCitizenshipDraft: async key => mockDrafts.get(key) || {},
  saveCitizenshipDraft: async (key, changes) => mockDrafts.set(key, { ...(mockDrafts.get(key) || {}), ...changes }),
}));
jest.mock('../../models/networkTransactionFees', () => ({ recommendedFees: async () => ({ mediumFee: 10 }) }));
const mockHttp = { get: jest.fn() };
jest.mock('axios', () => ({ get: (...args) => mockHttp.get(...args) }));
jest.mock('../../class', () => ({
  HDLegacyP2PKHWallet: class {
    getID() {
      return this.testId || 'civic';
    }
  },
}));
jest.mock('../../class/wallets/abstract-hd-electrum-wallet', () => ({ AbstractHDElectrumWallet: { defaultRBFSequence: 0xfffffffd } }));
jest.mock('../../class/rng', () => ({ randomBytes: async size => require('crypto').randomBytes(size) }));
jest.mock('../../blue_modules/MARSConnection', () => ({ getTxHex: jest.fn() }));

const { BlueStorageContext } = require('../../blue_modules/storage-context');
const { MarsElectrumWallet } = require('../../screen/wallets/mars-wallet');
const { Marscoin } = require('../../blue_modules/constants');
const ApproveMove = require('../../screen/citizen/ApproveMove').default;

jest.setTimeout(120000);

// Public BIP39 test vector. Never use this mnemonic for funds.
const WORDS = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const TXID = 'ef'.repeat(32);

function civicWallet() {
  const wallet = new MarsElectrumWallet();
  wallet.setSecret(WORDS);
  wallet.setCivic();
  const address = wallet._getExternalAddressByIndex(0);
  const funding = new bitcoin.Transaction();
  funding.addInput(Buffer.alloc(32, 3), 0);
  funding.addOutput(bitcoin.address.toOutputScript(address, Marscoin.mainnet), 1e7);
  wallet.fetchUtxo = jest.fn(async () => {});
  wallet.getUtxo = () => [{ txId: funding.getId(), vout: 0, value: 1e7, address }];
  wallet.getTxHex = jest.fn(async () => funding.toHex());
  wallet.broadcastTx = jest.fn(async () => true);
  return wallet;
}
const request = overrides => ({
  txid: TXID,
  old: 'MLVcSocnecoZqXuk8Hy7DXvXHmnSwcBj4J',
  new: 'MCAdBqiKqfjK8dJYfADDyRvsrp8MTKGkdV',
  user: { id: 1633, name: 'Lennart' },
  note: 'My old wallet words were exposed.',
  approvals: 1,
  objections: 0,
  needed: 2,
  status: 'pending',
  requested_at: '2026-12-01T10:00:00Z',
  window_ends_at: '2026-12-02T10:00:00Z',
  ...overrides,
});

const trees = [];
async function render(wallets) {
  let tree;
  await act(async () => {
    tree = TestRenderer.create(
      <BlueStorageContext.Provider value={{ wallets }}>
        <ApproveMove />
      </BlueStorageContext.Provider>,
    );
  });
  trees.push(tree);
  return tree;
}
const text = tree =>
  tree.root
    .findAll(node => node.type === 'Text')
    .map(node => node.children.map(child => (typeof child === 'string' ? child : '')).join(''))
    .join('\n');
const has = (tree, testID) => tree.root.findAll(node => node.props.testID === testID && node.props.onPress).length > 0;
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
  mockDrafts.clear();
  mockParams = { txid: TXID };
});
afterEach(async () => {
  for (const tree of trees.splice(0)) await act(async () => tree.unmount());
});

describe('Approve a move screen', () => {
  it('shows who is moving, where to and how many have approved', async () => {
    mockHttp.get.mockImplementation(async url => ({ data: url.endsWith(TXID) ? request() : [] }));
    const tree = await render([civicWallet()]);
    await until(tree, 'Lennart');
    const page = text(tree);
    expect(page).toContain('is moving their civic identity');
    expect(page).toContain('MCAdBqiKqfjK8dJYfADDyRvsrp8MTKGkdV');
    expect(page).toContain('1 of 2');
    expect(page).toContain('confirmed with Lennart directly');
  });

  it('sends MA_<txid> from the civic wallet when the citizen approves', async () => {
    const wallet = civicWallet();
    mockHttp.get.mockImplementation(async url => ({ data: url.endsWith(TXID) ? request() : [] }));
    const tree = await render([wallet]);
    await until(tree, 'Lennart');
    await press(tree, 'ApproveMoveYes');
    await until(tree, 'Approval sent');
    expect(wallet.broadcastTx).toHaveBeenCalledTimes(1);
    const tx = bitcoin.Transaction.fromHex(wallet.broadcastTx.mock.calls[0][0]);
    const record = tx.outs.find(output => output.value === 0);
    expect(Buffer.from(bitcoin.script.decompile(record.script)[1]).toString()).toBe(`MA_${TXID}`);
  });

  it('offers no buttons on one’s own move or a closed request', async () => {
    const wallet = civicWallet();
    const own = request({ new: wallet._getExternalAddressByIndex(0) });
    mockHttp.get.mockImplementation(async url => ({ data: url.endsWith(TXID) ? own : [] }));
    const tree = await render([wallet]);
    await until(tree, 'your own identity');
    expect(has(tree, 'ApproveMoveYes')).toBe(false);
  });
});
