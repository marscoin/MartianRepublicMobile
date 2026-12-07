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

describe('sending back an application', () => {
  const open = async (person = ada()) => {
    mockNavigation = stack('CivicHome', 'EndorseConfirmationScreen');
    mockParams = { person };
    return render(withWallet(<EndorseConfirmationScreen />));
  };
  // The last dialog's button with this text, pressed.
  const choose = async label => {
    const buttons = mockAlert.mock.calls[mockAlert.mock.calls.length - 1][2];
    await act(async () => buttons.find(button => button.text === label).onPress?.());
  };
  const sendBackButton = tree => tree.root.findAll(node => node.props.testID === 'SendBackApplication' && node.props.onPress)[0];

  it('asks which part is wrong, confirms, sends it back, and returns', async () => {
    mockPost.mockResolvedValue({ data: { status: 'sent_back', part: 'photo' } });
    const tree = await open();
    expect(text(tree)).toContain('Send back application');
    await act(async () => sendBackButton(tree).props.onPress());
    const [title, , choices] = mockAlert.mock.calls[0];
    expect(title).toBe('What needs to be redone?');
    expect(choices.map(choice => choice.text)).toEqual([
      'Photo is missing or not a real person',
      'Video is missing or incomplete',
      'Cancel',
    ]);
    await choose('Photo is missing or not a real person');
    expect(mockAlert.mock.calls[1][0]).toBe("Send back Ada Vance's application?");
    expect(mockPost).not.toHaveBeenCalled();
    await choose('Send back');
    expect(mockPost).toHaveBeenCalledWith(
      'https://martianrepublic.org/api/applications/reject',
      { applicant: ADA, reason: 'photo' },
      expect.objectContaining({ headers: { Authorization: 'Bearer session-token' } }),
    );
    expect(mockAlert.mock.calls[2][0]).toBe('Application sent back');
    expect(mockAlert.mock.calls.flat().join(' ')).not.toMatch(/reject/i);
    // Nothing left to endorse here: the photo is gone.
    expect(text(tree)).toContain('You sent back this application. Ada Vance will be asked to update their photo.');
    expect(buttonTitled(tree, 'Review endorsement fee').props.disabled).toBe(true);
    await choose('Done');
    expect(mockNavigation.goBack).toHaveBeenCalled();
  });

  it('sends nothing on Cancel', async () => {
    const tree = await open();
    await act(async () => sendBackButton(tree).props.onPress());
    await choose('Video is missing or incomplete');
    await choose('Cancel');
    expect(mockPost).not.toHaveBeenCalled();
    expect(buttonTitled(tree, 'Review endorsement fee').props.disabled).toBe(false);
  });

  it("shows the Republic's answer when it refuses, and keeps the endorsement open", async () => {
    mockPost.mockRejectedValue(
      Object.assign(new Error('Request failed'), {
        response: { status: 403, data: { error: 'Only citizens can send back an application.' } },
      }),
    );
    const tree = await open();
    await act(async () => sendBackButton(tree).props.onPress());
    await choose('Video is missing or incomplete');
    await choose('Send back');
    expect(mockAlert).toHaveBeenLastCalledWith('Application not sent back', 'Only citizens can send back an application.');
    expect(sendBackButton(tree)).toBeTruthy();
    expect(buttonTitled(tree, 'Review endorsement fee').props.disabled).toBe(false);
  });

  it("is not offered for one's own application", async () => {
    const tree = await open({ address: ME, user: { fullname: 'Me', citizen: { avatar_link: PHOTO } } });
    expect(sendBackButton(tree)).toBeUndefined();
  });
});

describe("the applicant's full profile", () => {
  const open = async person => {
    mockNavigation = stack('CivicHome', 'EndorseConfirmationScreen');
    mockParams = { person };
    return render(withWallet(<EndorseConfirmationScreen />));
  };
  const images = tree => tree.root.findAll(node => node.type === 'Image');

  it('opens from the applicant card and from "View full profile"', async () => {
    const tree = await open(ada());
    expect(text(tree)).toContain('View full profile');
    await act(async () => pressable(tree, 'EndorseViewProfile').props.onPress());
    await act(async () => pressable(tree, 'EndorseApplicantCard').props.onPress());
    expect(mockNavigation.navigate).toHaveBeenCalledTimes(2);
    expect(mockNavigation.navigate).toHaveBeenNthCalledWith(1, 'IndividualCitizenScreen', {
      person: expect.objectContaining({ address: ADA }),
    });
    expect(mockNavigation.navigate).toHaveBeenNthCalledWith(2, 'IndividualCitizenScreen', {
      person: expect.objectContaining({ address: ADA }),
    });
  });

  it('is not offered without a civic address to look up', async () => {
    const tree = await open({ user: { fullname: 'Nobody', citizen: { avatar_link: PHOTO } } });
    expect(pressable(tree, 'EndorseViewProfile')).toBeUndefined();
    expect(tree.root.findAll(node => node.props.testID === 'EndorseApplicantCard')[0].props.disabled).toBe(true);
  });

  it('shows a plain placeholder, never a stand-in picture, when there is no photo', async () => {
    mockGet.mockResolvedValue({ data: { citizen: { avatar_link: '' } } });
    const tree = await open(ada({ avatar_link: null }));
    expect(images(tree)).toHaveLength(0);
    expect(tree.root.findAll(node => node.props.testID === 'EndorseNoPhotoPlaceholder').length).toBeGreaterThan(0);
    expect(text(tree)).toContain('This applicant has no photo yet.');
  });

  it('cannot be endorsed when the photo does not load', async () => {
    const tree = await open(ada());
    await act(async () => images(tree)[0].props.onError());
    expect(images(tree)).toHaveLength(0);
    expect(text(tree)).toContain("This applicant's photo did not load, so it cannot be checked.");
    expect(buttonTitled(tree, 'Review endorsement fee').props.disabled).toBe(true);
  });
});
