// The Feed tab shows civic records from the chain next to forum threads and
// proposals, and a move record opens its review.
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

const mockNavigation = { navigate: jest.fn(), goBack: jest.fn() };
jest.mock('@react-navigation/native', () => ({ useNavigation: () => mockNavigation }));
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: ({ children }) => children }));
jest.mock('react-native-vector-icons/MaterialCommunityIcons', () => () => null);
jest.mock('../../blue_modules/civic-api', () => ({ getCivicToken: jest.fn(async () => null) }));
const mockGet = jest.fn();
jest.mock('axios', () => ({ get: (...args) => mockGet(...args) }));

const PublicSquare = require('../../screen/square/PublicSquare').default;

const TXID = 'ab'.repeat(32);
const records = [
  {
    id: 1,
    tag: 'CT',
    txid: 'cd'.repeat(32),
    mined: '2026-11-29T10:00:00Z',
    blockid: 3612000,
    user: { fullname: 'Ada', citizen: { firstname: 'Ada', lastname: 'Vance' } },
  },
  { id: 2, tag: 'MV', txid: TXID, message: 'Move requested: Mold -> Mnew', mined: '2026-11-30T10:00:00Z', user: { fullname: 'Lennart' } },
  { id: 3, tag: 'GP', txid: 'ef'.repeat(32), mined: null, user: { fullname: 'Unmined' } },
];

const text = tree =>
  tree.root
    .findAll(node => node.type === 'Text')
    .map(node => node.children.map(child => (typeof child === 'string' ? child : '')).join(''))
    .join('\n');

async function render() {
  let tree;
  await act(async () => {
    tree = TestRenderer.create(<PublicSquare />);
  });
  for (let i = 0; i < 50 && !text(tree).includes('Vance'); i++) {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 10));
    });
  }
  return tree;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockGet.mockImplementation(async url => {
    if (url.endsWith('/feed')) return { data: { data: records } };
    if (url.includes('/congress/proposals')) return { data: { data: [] } };
    return { data: { threads: [] } };
  });
});

describe('Feed tab, on-chain records', () => {
  it('shows mined records with who did what, and leaves out unmined ones', async () => {
    const tree = await render();
    const page = text(tree);
    expect(page).toContain('Ada Vance');
    expect(page).toContain('became a citizen');
    expect(page).toContain('asked to move their civic identity');
    expect(page).toContain('BLOCK 3,612,000');
    expect(page).not.toContain('Unmined');
    await act(async () => tree.unmount());
  });

  it('opens the review of a move request', async () => {
    const tree = await render();
    const card = tree.root.findAll(node => node.props.testID === 'Record-MV' && node.props.onPress)[0];
    await act(async () => card.props.onPress());
    expect(mockNavigation.navigate).toHaveBeenCalledWith('ApproveMove', { txid: TXID });
    await act(async () => tree.unmount());
  });
});
