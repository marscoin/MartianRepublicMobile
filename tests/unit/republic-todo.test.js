// Home's "Your Republic to-do" says what each time means: when approvals are
// needed by, or when voting closes.
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

const mockNavigation = { navigate: jest.fn() };
// Home coming back into view runs the latest focus effect again.
let mockRefocus = () => {};
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => mockNavigation,
  useFocusEffect: effect => {
    mockRefocus = effect;
    require('react').useEffect(effect, [effect]);
  },
}));
jest.mock('react-native-vector-icons/MaterialCommunityIcons', () => () => null);
const mockMe = 'MHBba2wdTaxZkRisBTe69VJW5JHjTtjCU1';
jest.mock('../../blue_modules/civic-api', () => ({
  getCivicToken: jest.fn(async () => 'token'),
  useCivicSession: () => ({ status: 'active', address: mockMe }),
}));
const mockGet = jest.fn();
jest.mock('axios', () => ({ get: (...args) => mockGet(...args) }));

const { default: RepublicTodo, applicant } = require('../../screen/workspace/RepublicTodo');
const AsyncStorage = require('@react-native-async-storage/async-storage').default;
const { RECENT_ENDORSEMENTS_KEY, REMEMBER_MS, recentEndorsements, rememberEndorsement } = require('../../blue_modules/recent-endorsements');

beforeEach(async () => {
  await AsyncStorage.clear();
  mockGet.mockReset();
  mockNavigation.navigate.mockClear();
});

const text = tree =>
  tree.root
    .findAll(node => node.type === 'Text')
    .map(node => node.children.map(child => (typeof child === 'string' ? child : '')).join(''))
    .join('\n');

it('labels a move approval and a vote by what their time means', async () => {
  mockGet.mockResolvedValue({
    data: [
      { kind: 'approve-move', title: 'Ada Vance asks to move their civic identity', ref: 'ab'.repeat(32), due_at: '2026-12-01T13:00:00Z' },
      { kind: 'vote', title: 'Vote on the budget', ref: '12', due_at: '2026-12-03T09:00:00Z' },
      { kind: 'endorse', title: 'Endorse a newcomer', ref: '7', due_at: null },
    ],
  });
  let tree;
  await act(async () => {
    tree = TestRenderer.create(<RepublicTodo />);
  });
  const page = text(tree);
  expect(page).toContain('Approve by ');
  expect(page).toContain('Voting closes ');
  expect(page).not.toContain('Until ');
  await act(async () => tree.unmount());
});

const ADA = 'MAbcdefghijkmnopqrstuvwxyz123456';

it('Endorse opens the endorsement for that applicant, with their name and photo', async () => {
  mockGet.mockImplementation(async url => {
    if (url.includes('/api/citizen/')) {
      return { data: { citizen: { firstname: 'Ada', lastname: 'Vance', avatar_link: 'https://ipfs.marscoin.org/ipfs/QmA', public_address: ADA } } };
    }
    return { data: [{ kind: 'endorse', title: 'Endorse Ada V.', detail: 'Applied for citizenship.', ref: ADA, due_at: null }] };
  });
  let tree;
  await act(async () => {
    tree = TestRenderer.create(<RepublicTodo />);
  });
  const button = tree.root.findAll(node => node.props.title === 'Endorse' && node.props.onPress)[0];
  await act(async () => button.props.onPress());
  expect(mockNavigation.navigate).toHaveBeenCalledWith('EndorseConfirmationScreen', {
    person: {
      address: ADA,
      user: { fullname: 'Ada Vance', citizen: { displayname: undefined, avatar_link: 'https://ipfs.marscoin.org/ipfs/QmA', liveness_link: undefined } },
    },
  });
  await act(async () => tree.unmount());
});

it('falls back to the name in the title, and never fetches for a malformed address', async () => {
  const get = jest.fn(async () => {
    throw new Error('offline');
  });
  expect(await applicant(ADA, { title: 'Endorse Ada V.' }, get)).toEqual({ address: ADA, user: { fullname: 'Ada V.', citizen: undefined } });
  await applicant('../../admin', { title: 'Endorse X' }, get);
  expect(get).toHaveBeenCalledTimes(1);
});

// ---------------------------------------------------------------------------
// An endorsement already sent from this phone

const BEN = 'MBenjaminAbcdefghijkmnopqrstuvw';
const todoWith = (...refs) =>
  mockGet.mockImplementation(async url => {
    if (url.includes('/api/citizen/')) throw new Error('not needed');
    return {
      data: refs.map(([ref, name]) => ({
        kind: 'endorse',
        title: `Endorse ${name}`,
        detail: 'Applied for citizenship.',
        ref,
        due_at: null,
      })),
    };
  });

it('shows an applicant this phone endorsed as done, waiting for the chain, with no button', async () => {
  await rememberEndorsement(mockMe, { recipient: ADA, txid: 'ed'.repeat(32) });
  todoWith([ADA, 'Ada Vance'], [BEN, 'Ben Okafor']);
  let tree;
  await act(async () => {
    tree = TestRenderer.create(<RepublicTodo />);
  });
  const page = text(tree);
  expect(page).toContain('You endorsed Ada Vance');
  expect(page).toContain('Waiting for the chain to confirm');
  expect(page).not.toContain('Endorse Ada Vance');
  expect(page).toContain('Endorse Ben Okafor');
  // Only Ben can still be endorsed.
  expect(tree.root.findAll(node => node.props.title === 'Endorse' && node.props.onPress)).toHaveLength(1);
  await act(async () => tree.unmount());
});

it('forgets an endorsement once the Republic stops listing that applicant', async () => {
  await rememberEndorsement(mockMe, { recipient: ADA, txid: 'ed'.repeat(32) });
  await rememberEndorsement(mockMe, { recipient: BEN, txid: 'ee'.repeat(32) });
  todoWith([BEN, 'Ben Okafor']);
  let tree;
  await act(async () => {
    tree = TestRenderer.create(<RepublicTodo />);
  });
  expect(text(tree)).toContain('You endorsed Ben Okafor');
  expect((await recentEndorsements(mockMe)).map(entry => entry.recipient)).toEqual([BEN]);
  await act(async () => tree.unmount());
});

it('keeps showing the endorsement as done when the to-do cannot be refreshed', async () => {
  todoWith([ADA, 'Ada Vance']);
  let tree;
  await act(async () => {
    tree = TestRenderer.create(<RepublicTodo />);
  });
  expect(text(tree)).toContain('Endorse Ada Vance');
  // The citizen endorses Ada, then comes back to Home while offline.
  await rememberEndorsement(mockMe, { recipient: ADA, txid: 'ed'.repeat(32) });
  mockGet.mockRejectedValue(new Error('offline'));
  await act(async () => mockRefocus());
  expect(text(tree)).toContain('You endorsed Ada Vance');
  await act(async () => tree.unmount());
});

describe('recent endorsements', () => {
  const now = Date.parse('2026-11-30T12:00:00Z');

  it('are kept per civic address', async () => {
    await rememberEndorsement(mockMe, { recipient: ADA, txid: 'ed'.repeat(32) }, now);
    expect(await recentEndorsements(mockMe, { now })).toEqual([{ recipient: ADA, txid: 'ed'.repeat(32), at: now }]);
    expect(await recentEndorsements(BEN, { now })).toEqual([]);
  });

  it('expire after a day', async () => {
    await rememberEndorsement(mockMe, { recipient: ADA, txid: 'ed'.repeat(32) }, now);
    expect(await recentEndorsements(mockMe, { now: now + REMEMBER_MS - 1 })).toHaveLength(1);
    expect(await recentEndorsements(mockMe, { now: now + REMEMBER_MS })).toEqual([]);
    expect(JSON.parse(await AsyncStorage.getItem(RECENT_ENDORSEMENTS_KEY))).toEqual({});
  });

  it('keep one entry per applicant, the latest', async () => {
    await rememberEndorsement(mockMe, { recipient: ADA, txid: 'ed'.repeat(32) }, now);
    await rememberEndorsement(mockMe, { recipient: ADA, txid: 'ef'.repeat(32) }, now + 1000);
    expect(await recentEndorsements(mockMe, { now: now + 2000 })).toEqual([{ recipient: ADA, txid: 'ef'.repeat(32), at: now + 1000 }]);
  });

  it('ignore what is not an endorsement, and unreadable storage', async () => {
    expect(await rememberEndorsement(mockMe, { recipient: ADA })).toBe(false);
    expect(await rememberEndorsement(null, { recipient: ADA, txid: 'ed'.repeat(32) })).toBe(false);
    await AsyncStorage.setItem(RECENT_ENDORSEMENTS_KEY, '{not json');
    expect(await recentEndorsements(mockMe)).toEqual([]);
    expect(await rememberEndorsement(mockMe, { recipient: ADA, txid: 'ed'.repeat(32) })).toBe(true);
  });
});
