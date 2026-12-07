// A citizen's or applicant's profile: opened with a person from the citizens
// lists, or with only a civic address (the endorsement screen, Public Square).
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

let mockParams = {};
const mockNavigation = { goBack: jest.fn(), navigate: jest.fn() };
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => mockNavigation,
  useRoute: () => ({ params: mockParams }),
}));
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: ({ children }) => children }));
jest.mock('react-native-elements', () => ({ Icon: () => null }));
jest.mock('react-native-video', () => 'Video');
jest.mock('react-native-snackbar', () => ({ show: jest.fn(), LENGTH_SHORT: 0 }));
const mockGet = jest.fn();
jest.mock('axios', () => ({ get: (...args) => mockGet(...args) }));

const IndividualCitizenScreen = require('../../screen/citizen/individualCitizenScreen').default;

const ADA = 'MAbcdefghijkmnopqrstuvwxyz123456';
const PHOTO = 'https://ipfs.marscoin.org/ipfs/QmPhoto';
const VIDEO = 'https://ipfs.marscoin.org/ipfs/QmVideo';
const record = {
  citizen: { firstname: null, lastname: null, displayname: 'ADA', shortbio: 'Ready for Mars.', avatar_link: PHOTO, liveness_link: VIDEO },
  profile: { general_public: 1, isCitizen: null },
  feedItems: [],
  activity: [{ userid: 7, fullname: 'Ada Vance', tag: 'GP', mined: '2026-04-16 04:54:13' }],
};
const text = tree =>
  tree.root
    .findAll(node => node.type === 'Text')
    .map(node => node.children.map(child => (typeof child === 'string' ? child : '')).join(''))
    .join('\n');
const byType = (tree, type) => tree.root.findAll(node => node.type === type);

const trees = [];
async function render() {
  let tree;
  await act(async () => {
    tree = TestRenderer.create(<IndividualCitizenScreen />);
  });
  trees.push(tree);
  return tree;
}

beforeEach(() => {
  mockGet.mockReset();
});

afterEach(async () => {
  while (trees.length) {
    const tree = trees.pop();
    await act(async () => tree.unmount());
  }
});

it('shows the full profile from a civic address alone', async () => {
  mockParams = { address: ADA };
  mockGet.mockResolvedValue({ data: record });
  const tree = await render();
  expect(mockGet).toHaveBeenCalledWith(
    `https://martianrepublic.org/api/citizen/${ADA}`,
    expect.objectContaining({ timeout: expect.any(Number) }),
  );
  expect(byType(tree, 'Image')[0].props.source).toEqual({ uri: PHOTO });
  expect(byType(tree, 'Video')[0].props.source).toEqual({ uri: VIDEO });
  const shown = text(tree);
  expect(shown).toContain('ADA');
  expect(shown).toContain('Ready for Mars.');
  expect(shown).toContain(ADA);
  expect(shown).toContain('MCR Public since');
  expect(shown).toContain(VIDEO);
});

it('shows the video of someone opened from the endorsement screen, whose person has no profile', async () => {
  // As the endorsement screen passes a Home to-do applicant: a user without a profile.
  mockParams = { person: { address: ADA, user: { fullname: 'Ada Vance', citizen: { avatar_link: PHOTO } } } };
  mockGet.mockResolvedValue({ data: record });
  const tree = await render();
  expect(byType(tree, 'Video')[0].props.source).toEqual({ uri: VIDEO });
  expect(text(tree)).toContain('Ada Vance');
});

it('keeps what came with the person when the Republic cannot be reached', async () => {
  mockParams = {
    person: {
      address: ADA,
      mined: '2026-04-16T04:54:13Z',
      user: { fullname: 'Ada Vance', profile: { citizen: 1, endorse_cnt: 3 }, citizen: { avatar_link: PHOTO, liveness_link: VIDEO } },
    },
  };
  mockGet.mockRejectedValue(new Error('offline'));
  const tree = await render();
  expect(byType(tree, 'Video')[0].props.source).toEqual({ uri: VIDEO });
  expect(text(tree)).toContain('MCR Citizen since');
  expect(text(tree)).toContain('3');
});

it('opens the video in the browser, which plays formats the in-app player cannot', async () => {
  mockParams = { address: ADA };
  mockGet.mockResolvedValue({ data: record });
  const openURL = jest.spyOn(require('react-native').Linking, 'openURL').mockResolvedValue(true);
  const tree = await render();
  const open = tree.root.findAll(node => node.props.testID === 'ProfileOpenVideo' && node.props.onPress)[0];
  await act(async () => open.props.onPress());
  expect(openURL).toHaveBeenCalledWith(VIDEO);
  openURL.mockRestore();
});

it('names someone once when their display name is their name', async () => {
  mockParams = { person: { address: ADA, user: { fullname: 'ADA' } } };
  mockGet.mockResolvedValue({ data: record });
  const tree = await render();
  const lines = text(tree).split('\n');
  expect(lines.filter(line => line === 'ADA')).toHaveLength(1);
});

it('shows a plain placeholder and no video without a photo or video, and never a link that is not https', async () => {
  mockParams = { address: ADA };
  mockGet.mockResolvedValue({ data: { ...record, citizen: { ...record.citizen, avatar_link: '', liveness_link: 'data:text/html,hi' } } });
  const tree = await render();
  expect(byType(tree, 'Image')).toHaveLength(0);
  expect(byType(tree, 'Video')).toHaveLength(0);
  expect(text(tree)).toContain('NO PHOTO');
  expect(text(tree)).toContain('VIDEO UNAVAILABLE');
  expect(text(tree)).not.toContain('data:text');
});

it('does not ask the Republic about something that is not a civic address', async () => {
  mockParams = { address: '../admin' };
  const tree = await render();
  expect(mockGet).not.toHaveBeenCalled();
  expect(text(tree)).toContain('VIDEO UNAVAILABLE');
});
