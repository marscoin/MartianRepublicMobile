import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

// The website sign-in confirmation: what the citizen sees before the phone signs.
const mockNavigation = { goBack: jest.fn(), navigate: jest.fn() };
let mockParams = {};
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => mockNavigation,
  useRoute: () => ({ params: mockParams }),
}));
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: ({ children }) => children }));
jest.mock('react-native-elements', () => ({ Icon: () => null }));
jest.mock('axios', () => ({ get: jest.fn(), post: jest.fn() }));
jest.mock('../../blue_modules/storage-context', () => {
  const { createContext } = require('react');
  return { BlueStorageContext: createContext({}) };
});

const axios = require('axios');
const { BlueStorageContext } = require('../../blue_modules/storage-context');
const RepublicLoginScreen = require('../../screen/citizen/republicLoginScreen').default;

const issued = Math.floor(Date.now() / 1000) - 120;
const code = `https://martianrepublic.org/api/marsauth?sid=${issued}_0123456789abcdef0123&c=fedcba9876543210fedc_${issued}&t=${issued.toString(16)}`;
const civic = { civic: true, _getExternalAddressByIndex: () => 'MHBba2wdTaxZkRisBTe69VJW5JHjTtjCU1' };

const trees = [];
async function render() {
  let tree;
  await act(async () => {
    tree = TestRenderer.create(
      <BlueStorageContext.Provider value={{ wallets: [civic] }}>
        <RepublicLoginScreen />
      </BlueStorageContext.Provider>,
    );
  });
  await act(async () => {});
  trees.push(tree);
  return tree;
}
const text = tree =>
  tree.root
    .findAll(node => node.type === 'Text')
    .map(node => node.children.map(child => (typeof child === 'string' ? child : '')).join(''))
    .join('\n');
const signButton = tree => tree.root.findAll(node => node.props.testID === 'RepublicLoginConfirm' && 'disabled' in node.props)[0];

beforeEach(() => {
  jest.clearAllMocks();
  mockParams = { url: code };
});
afterEach(async () => {
  for (const tree of trees.splice(0)) await act(async () => tree.unmount());
});

describe('Website sign-in confirmation', () => {
  it('says which browser asked and when, before the phone signs', async () => {
    axios.get.mockResolvedValue({
      status: 200,
      data: {
        browser: 'Chrome on Linux',
        requested_at: new Date((issued - 60) * 1000).toISOString(),
        expires_at: new Date((issued + 600) * 1000).toISOString(),
      },
    });
    const tree = await render();
    expect(axios.get.mock.calls[0][0]).toBe(`https://martianrepublic.org/api/qrlogin/info?sid=${issued}_0123456789abcdef0123`);
    const output = text(tree);
    expect(output).toContain('Sign in on the website: Chrome on Linux, requested 3 min ago');
    expect(output).not.toContain('Only approve if');
    expect(signButton(tree).props.disabled).toBe(false);
    expect(axios.post).not.toHaveBeenCalled();
  });

  it.each([
    ['the code is not open on the website', () => Promise.reject(Object.assign(new Error('404'), { response: { status: 404 } }))],
    ['the website cannot be reached', () => Promise.reject(new Error('Network Error'))],
  ])('keeps the usual prompt and adds a warning when %s', async (_, answer) => {
    axios.get.mockImplementation(answer);
    const output = text(await render());
    expect(output).toContain('Continue only if you opened the sign-in page yourself, just now.');
    expect(output).toContain('Only approve if you are signing in on martianrepublic.org yourself right now.');
    expect(output).not.toContain('Sign in on the website:');
  });

  it('cannot be confirmed while the website is still being asked', async () => {
    let answer;
    axios.get.mockReturnValue(new Promise(resolve => (answer = resolve)));
    const tree = await render();
    expect(signButton(tree).props.disabled).toBe(true);
    expect(text(tree)).toContain('Asking the website which browser this code is for');
    await act(async () => answer({ status: 404 }));
    expect(signButton(tree).props.disabled).toBe(false);
    expect(text(tree)).toContain('Only approve if you are signing in on martianrepublic.org yourself right now.');
  });
});
