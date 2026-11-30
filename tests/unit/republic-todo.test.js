// Home's "Your Republic to-do" says what each time means: when approvals are
// needed by, or when voting closes.
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

const mockNavigation = { navigate: jest.fn() };
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => mockNavigation,
  useFocusEffect: effect => require('react').useEffect(effect, [effect]),
}));
jest.mock('react-native-vector-icons/MaterialCommunityIcons', () => () => null);
jest.mock('../../blue_modules/civic-api', () => ({
  getCivicToken: jest.fn(async () => 'token'),
  useCivicSession: () => ({ status: 'active' }),
}));
const mockGet = jest.fn();
jest.mock('axios', () => ({ get: (...args) => mockGet(...args) }));

const RepublicTodo = require('../../screen/workspace/RepublicTodo').default;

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
