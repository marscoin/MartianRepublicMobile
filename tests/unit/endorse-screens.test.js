// The endorsement screens: where "Done" leads, and what an endorsement leaves
// behind for Home's to-do. Navigation, the server and the chain are stand-ins
// that record what the screens asked for.
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

let mockNavigation = {};
let mockParams = {};
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => mockNavigation,
  useRoute: () => ({ params: mockParams }),
}));
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: ({ children }) => children }));
jest.mock('react-native-elements', () => ({ Icon: () => null }));
const mockAlert = jest.fn();
jest.mock('../../components/MarsDialog', () => ({ marsAlert: (...args) => mockAlert(...args) }));
jest.mock('../../blue_modules/storage-context', () => {
  const { createContext } = require('react');
  return { BlueStorageContext: createContext({}) };
});
jest.mock('../../blue_modules/civic-api', () => ({ getCivicToken: jest.fn(async () => 'session-token') }));
let mockDraft = {};
jest.mock('../../blue_modules/citizenship-draft', () => ({
  readCitizenshipDraft: jest.fn(async () => mockDraft),
  saveCitizenshipDraft: jest.fn(async () => {}),
}));
const mockPublish = jest.fn();
jest.mock('../../blue_modules/citizenship-publication', () => ({
  publishCitizenshipTransaction: (...args) => mockPublish(...args),
}));
jest.mock('../../models/networkTransactionFees', () => ({
  __esModule: true,
  default: { recommendedFees: async () => ({ mediumFee: 2 }) },
}));
jest.mock('../../blue_modules/MARSConnection', () => ({ waitTillConnected: jest.fn(async () => {}), getTxHex: jest.fn() }));
const mockGet = jest.fn();
const mockPost = jest.fn();
jest.mock('axios', () => ({ get: (...args) => mockGet(...args), post: (...args) => mockPost(...args) }));

const AsyncStorage = require('@react-native-async-storage/async-storage').default;
const { BlueStorageContext } = require('../../blue_modules/storage-context');
const { recentEndorsements } = require('../../blue_modules/recent-endorsements');
const EndorseSuccessScreen = require('../../screen/citizen/endorseSuccessScreen').default;
const EndorseConfirmationScreen = require('../../screen/citizen/endorseConfirmationScreen').default;

const ME = 'MHBba2wdTaxZkRisBTe69VJW5JHjTtjCU1';
const ADA = 'MAbcdefghijkmnopqrstuvwxyz123456';
const PHOTO = 'https://ipfs.marscoin.org/ipfs/QmPhoto';
const civicWallet = { civic: true, _getExternalAddressByIndex: () => ME };
const withWallet = element => <BlueStorageContext.Provider value={{ wallets: [civicWallet] }}>{element}</BlueStorageContext.Provider>;
const ada = (citizen = { avatar_link: PHOTO }) => ({ address: ADA, user: { fullname: 'Ada Vance', citizen } });
const text = tree =>
  tree.root
    .findAll(node => node.type === 'Text')
    .map(node => node.children.map(child => (typeof child === 'string' ? child : '')).join(''))
    .join('\n');
const buttonTitled = (tree, title) =>
  tree.root.findAll(node => node.props.accessibilityRole === 'button' && node.props.onPress && text({ root: node }).includes(title))[0];

beforeEach(async () => {
  await AsyncStorage.clear();
  mockDraft = {};
  mockAlert.mockReset();
  mockPublish.mockReset();
  mockGet.mockReset();
  mockPost.mockReset();
});

const trees = [];
async function render(element) {
  let tree;
  await act(async () => {
    tree = TestRenderer.create(element);
  });
  trees.push(tree);
  return tree;
}
const pressable = (tree, testID) => tree.root.findAll(node => node.props.testID === testID && node.props.onPress)[0];

afterEach(async () => {
  while (trees.length) {
    const tree = trees.pop();
    await act(async () => tree.unmount());
  }
});

// A stack whose routes are named in order, the last one showing.
function stack(...names) {
  return {
    getState: () => ({ index: names.length - 1, routes: names.map((name, i) => ({ key: `${name}-${i}`, name })) }),
    pop: jest.fn(),
    goBack: jest.fn(),
    canGoBack: () => names.length > 1,
    navigate: jest.fn(),
  };
}

describe('after an endorsement is submitted', () => {
  beforeEach(() => {
    mockParams = { txid: 'ab'.repeat(32) };
  });

  it('"Done" returns to Home, taking the confirmation and success screens away', async () => {
    mockNavigation = stack('CivicHome', 'EndorseConfirmationScreen', 'EndorseSuccessScreen');
    const tree = await render(<EndorseSuccessScreen />);
    const done = pressable(tree, 'EndorseDone');
    expect(done.findByType(require('react-native').Text).props.children).toBe('Done');
    await act(async () => done.props.onPress());
    expect(mockNavigation.pop).toHaveBeenCalledWith(2);
    expect(mockNavigation.navigate).not.toHaveBeenCalled();
  });

  it('"Done" returns to the citizens list the same way', async () => {
    mockNavigation = stack('PublicSquare', 'CitizenScreen', 'EndorseConfirmationScreen', 'EndorseSuccessScreen');
    const tree = await render(<EndorseSuccessScreen />);
    await act(async () => pressable(tree, 'EndorseDone').props.onPress());
    expect(mockNavigation.pop).toHaveBeenCalledWith(2);
    expect(mockNavigation.navigate).not.toHaveBeenCalled();
  });

  it('"Done" goes back one screen when the success screen was not opened from a confirmation', async () => {
    mockNavigation = stack('CitizenScreen', 'EndorseSuccessScreen');
    const tree = await render(<EndorseSuccessScreen />);
    await act(async () => pressable(tree, 'EndorseDone').props.onPress());
    expect(mockNavigation.goBack).toHaveBeenCalledTimes(1);
    expect(mockNavigation.pop).not.toHaveBeenCalled();
  });
});

describe('confirming an endorsement', () => {
  const prepared = { address: ME, txid: 'ed'.repeat(32), txHex: '00', fee: 1000, status: 'prepared' };

  it("remembers it for Home's to-do once it is submitted", async () => {
    mockDraft = { publication: prepared };
    mockPublish.mockResolvedValue({ ...prepared, status: 'submitted' });
    mockNavigation = stack('CivicHome', 'EndorseConfirmationScreen');
    mockParams = { person: ada() };
    const tree = await render(withWallet(<EndorseConfirmationScreen />));
    await act(async () => buttonTitled(tree, 'Confirm endorsement').props.onPress());
    expect(mockNavigation.navigate).toHaveBeenCalledWith('EndorseSuccessScreen', expect.objectContaining({ txid: prepared.txid }));
    expect(await recentEndorsements(ME)).toEqual([expect.objectContaining({ recipient: ADA, txid: prepared.txid })]);
  });

  it('remembers nothing when the submission is not confirmed', async () => {
    mockDraft = { publication: prepared };
    mockPublish.mockRejectedValue(new Error('The network did not acknowledge the transaction.'));
    mockNavigation = stack('CivicHome', 'EndorseConfirmationScreen');
    mockParams = { person: ada() };
    const tree = await render(withWallet(<EndorseConfirmationScreen />));
    await act(async () => buttonTitled(tree, 'Confirm endorsement').props.onPress());
    expect(mockAlert).toHaveBeenCalledWith('Submission pending', expect.any(String));
    expect(await recentEndorsements(ME)).toEqual([]);
  });
});

describe('no photo, no endorsement', () => {
  const citizenURL = `https://martianrepublic.org/api/citizen/${ADA}`;
  const open = async person => {
    mockNavigation = stack('CivicHome', 'EndorseConfirmationScreen');
    mockParams = { person };
    return render(withWallet(<EndorseConfirmationScreen />));
  };
  const endorseButton = tree => buttonTitled(tree, 'Review endorsement fee');
  const shownPhoto = tree => tree.root.findAll(node => node.type === 'Image')[0].props.source;

  it('lets a citizen endorse someone whose photo came with them, without asking again', async () => {
    const tree = await open(ada());
    expect(endorseButton(tree).props.disabled).toBe(false);
    expect(shownPhoto(tree)).toEqual({ uri: PHOTO });
    expect(text(tree)).not.toContain('has no photo yet');
    expect(mockGet).not.toHaveBeenCalled();
  });

  it('asks the Republic for the photo when none came with them, and shows it', async () => {
    mockGet.mockResolvedValue({ data: { citizen: { avatar_link: PHOTO, public_address: ADA } } });
    const tree = await open(ada({ avatar_link: null }));
    expect(mockGet).toHaveBeenCalledWith(citizenURL, expect.anything());
    expect(endorseButton(tree).props.disabled).toBe(false);
    expect(shownPhoto(tree)).toEqual({ uri: PHOTO });
  });

  it('refuses when the Republic has no photo either', async () => {
    mockGet.mockResolvedValue({ data: { citizen: { avatar_link: '', public_address: ADA } } });
    const tree = await open(ada({ avatar_link: null }));
    expect(endorseButton(tree).props.disabled).toBe(true);
    expect(text(tree)).toContain('This applicant has no photo yet. Citizens can only endorse someone whose photo they have checked.');
  });

  it('refuses when the photo cannot be checked', async () => {
    mockGet.mockRejectedValue(new Error('offline'));
    const tree = await open(ada({}));
    expect(endorseButton(tree).props.disabled).toBe(true);
    expect(text(tree)).toContain('This applicant has no photo yet.');
    await act(async () => endorseButton(tree).props.onPress());
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('applies to the citizens list, which opens the same screen', async () => {
    mockGet.mockResolvedValue({ data: { citizen: { avatar_link: null } } });
    // As screen/citizen/citizenScreen.js passes a member of the general public.
    const tree = await open({
      address: ADA,
      created_at: '2026-11-01',
      user: { fullname: 'Ada Vance', citizen: { avatar_link: null }, profile: { citizen: null } },
    });
    expect(endorseButton(tree).props.disabled).toBe(true);
    expect(text(tree)).toContain('This applicant has no photo yet.');
  });
});
