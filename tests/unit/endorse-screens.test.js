// The endorsement screens: where "Done" leads. Navigation is a stand-in that
// records what the screen asked for.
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

const EndorseSuccessScreen = require('../../screen/citizen/endorseSuccessScreen').default;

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
