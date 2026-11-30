// An application a citizen sent back, from the applicant's side: what the
// Republic answers, the card on Home, and the application page that takes the
// part again. The server, the phone's storage and the camera are stand-ins.
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

const mockNavigation = { navigate: jest.fn(), goBack: jest.fn() };
let mockParams = {};
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => mockNavigation,
  useRoute: () => ({ params: mockParams }),
  useFocusEffect: effect => require('react').useEffect(effect, [effect]),
}));
jest.mock('react-native-elements', () => ({ Icon: () => null }));
jest.mock(
  'react-native-linear-gradient',
  () =>
    ({ children }) =>
      children || null,
);
jest.mock('react-native-camera', () => ({ RNCamera: { Constants: { Type: { front: 'front' }, FlashMode: { off: 'off' } } } }));
jest.mock('react-native-compressor', () => ({ Image: { compress: jest.fn() } }));
jest.mock('react-native-fs', () => ({ stat: jest.fn(), readFile: jest.fn() }));
jest.mock('../../helpers/scan-qr', () => ({ requestCameraAuthorization: jest.fn() }));
jest.mock('../../components/themes', () => ({
  useTheme: () => ({ colors: {}, fonts: { fontFamily: 'System', regular: { fontFamily: 'System' } } }),
}));
jest.mock('../../loc', () => ({}));
const mockAlert = jest.fn();
jest.mock('../../components/MarsDialog', () => ({ marsAlert: (...args) => mockAlert(...args) }));
const ME = 'MHBba2wdTaxZkRisBTe69VJW5JHjTtjCU1';
jest.mock('../../blue_modules/civic-api', () => ({
  getCivicToken: jest.fn(async () => 'session-token'),
  useCivicSession: () => ({ status: 'active', address: 'MHBba2wdTaxZkRisBTe69VJW5JHjTtjCU1' }),
}));
jest.mock('../../blue_modules/storage-context', () => {
  const { createContext } = require('react');
  return { BlueStorageContext: createContext({}) };
});
let mockDraft = {};
const mockSaveDraft = jest.fn(async (address, changes) => {
  mockDraft = { ...mockDraft, ...changes };
});
jest.mock('../../blue_modules/citizenship-draft', () => ({
  readCitizenshipDraft: jest.fn(async () => mockDraft),
  saveCitizenshipDraft: (...args) => mockSaveDraft(...args),
  ipfsURL: x => x,
}));
const mockGet = jest.fn();
const mockPost = jest.fn();
jest.mock('axios', () => ({ get: (...args) => mockGet(...args), post: (...args) => mockPost(...args) }));

const {
  APPLICATION_STATUS_URL,
  SEND_BACK_URL,
  fetchApplicationStatus,
  sendBackApplication,
  sentBackDraftChanges,
  sentBackMessage,
} = require('../../blue_modules/application-status');
const { BlueStorageContext } = require('../../blue_modules/storage-context');
const ApplicationSentBack = require('../../screen/workspace/ApplicationSentBack').default;
const ApplicationPage = require('../../screen/citizen/joinGeneralPublicApplication').default;

const OLD_PHOTO = 'https://ipfs.marscoin.org/ipfs/QmOldPhoto';
const OLD_VIDEO = 'https://ipfs.marscoin.org/ipfs/QmOldVideo';
const PHOTO_SENT_BACK = { field: 'photo', reason: 'Photo is missing or not a real person', at: '2026-11-30T12:00:00Z' };

const trees = [];
async function render(element) {
  let tree;
  await act(async () => {
    tree = TestRenderer.create(element);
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
const byTestID = (tree, testID) => tree.root.findAll(node => node.props.testID === testID && node.props.onPress)[0];
// The Republic: the applicant's status, and their record as /api/scitizen returns it.
function republic({ sentBack = null, citizen = {} } = {}) {
  mockGet.mockImplementation(async url => {
    if (url === APPLICATION_STATUS_URL) return { data: { sent_back: sentBack } };
    throw new Error(`unexpected ${url}`);
  });
  mockPost.mockImplementation(async url => {
    if (url === 'https://martianrepublic.org/api/scitizen') return { data: { citizen } };
    throw new Error(`unexpected ${url}`);
  });
}

beforeEach(() => {
  mockParams = {};
  mockDraft = {};
  mockGet.mockReset();
  mockPost.mockReset();
  mockSaveDraft.mockClear();
  mockNavigation.navigate.mockReset();
});
afterEach(async () => {
  while (trees.length) {
    const tree = trees.pop();
    await act(async () => tree.unmount());
  }
});

describe('what the Republic answers', () => {
  it('reads the newest send-back still unanswered, signed in', async () => {
    const get = jest.fn(async () => ({ data: { sent_back: PHOTO_SENT_BACK } }));
    expect(await fetchApplicationStatus({ token: 't', get })).toEqual({
      part: 'photo',
      reason: 'Photo is missing or not a real person',
      at: '2026-11-30T12:00:00Z',
    });
    expect(get).toHaveBeenCalledWith(APPLICATION_STATUS_URL, expect.objectContaining({ headers: { Authorization: 'Bearer t' } }));
  });

  it('is nothing to show when there is none, or the answer makes no sense', async () => {
    for (const data of [{ sent_back: null }, {}, null, { sent_back: { field: 'avatar_link', reason: 'x' } }]) {
      expect(await fetchApplicationStatus({ token: 't', get: async () => ({ data }) })).toBeNull();
    }
    expect(await fetchApplicationStatus({ token: 't', get: async () => ({ data: { sent_back: { field: 'video' } } }) })).toEqual({
      part: 'video',
      reason: 'Video is missing or incomplete',
      at: null,
    });
  });

  it('says what was sent back and what to do, in plain words', () => {
    expect(sentBackMessage({ part: 'photo', reason: 'Photo is missing or not a real person' })).toBe(
      'Your application was sent back: Photo is missing or not a real person. Update your photo and publish it again.',
    );
    expect(sentBackMessage({ part: 'video', reason: 'Video is missing or incomplete.' })).toBe(
      'Your application was sent back: Video is missing or incomplete. Update your video and publish it again.',
    );
  });
});

describe('a citizen sending an application back', () => {
  const APPLICANT = 'MAbcdefghijkmnopqrstuvwxyz123456';

  it('names the applicant by civic address and the part by photo or video', async () => {
    const post = jest.fn(async () => ({ data: { status: 'sent_back', part: 'video' } }));
    expect(await sendBackApplication({ token: 't', post, applicant: APPLICANT, part: 'video' })).toBe('sent_back');
    expect(post).toHaveBeenCalledWith(
      SEND_BACK_URL,
      { applicant: APPLICANT, reason: 'video' },
      expect.objectContaining({ headers: { Authorization: 'Bearer t' } }),
    );
  });

  it("passes on the Republic's refusal, and says plainly when to wait", async () => {
    const refuse = (status, data) => async () => {
      throw Object.assign(new Error('Request failed'), { response: { status, data } });
    };
    await expect(
      sendBackApplication({
        token: 't',
        post: refuse(403, { error: 'Only an open application can be sent back.' }),
        applicant: APPLICANT,
        part: 'photo',
      }),
    ).rejects.toThrow('Only an open application can be sent back.');
    await expect(
      sendBackApplication({ token: 't', post: refuse(429, { message: 'Too Many Attempts.' }), applicant: APPLICANT, part: 'photo' }),
    ).rejects.toThrow('Please wait a minute');
    await expect(sendBackApplication({ token: 't', post: jest.fn(), applicant: APPLICANT, part: 'duplicate' })).rejects.toThrow(
      'Choose the photo or the video.',
    );
  });
});

describe('the application kept on this phone', () => {
  it('drops a photo the Republic no longer has, and lets a published application be published anew', () => {
    const draft = { photo: OLD_PHOTO, video: OLD_VIDEO, publication: { status: 'submitted', txid: 'ab' } };
    expect(sentBackDraftChanges(draft, { avatar_link: null, liveness_link: OLD_VIDEO })).toEqual({ photo: null, publication: null });
    expect(sentBackDraftChanges(draft, { avatar_link: OLD_PHOTO, liveness_link: '' })).toEqual({ video: null, publication: null });
  });

  it('keeps everything while the Republic has both, or cannot be asked', () => {
    const draft = { photo: OLD_PHOTO, video: OLD_VIDEO, publication: { status: 'submitted' } };
    expect(sentBackDraftChanges(draft, { avatar_link: OLD_PHOTO, liveness_link: OLD_VIDEO })).toBeNull();
    expect(sentBackDraftChanges(draft, null)).toBeNull();
  });

  it('never drops a publication that may still be on its way', () => {
    const draft = { photo: OLD_PHOTO, publication: { status: 'pending' } };
    expect(sentBackDraftChanges(draft, { avatar_link: null })).toEqual({ photo: null });
  });
});

describe('the card on Home', () => {
  it('says why the application was sent back, and leads to the part to change', async () => {
    republic({ sentBack: PHOTO_SENT_BACK });
    const tree = await render(<ApplicationSentBack />);
    expect(text(tree)).toContain(
      'Your application was sent back: Photo is missing or not a real person. Update your photo and publish it again.',
    );
    expect(text(tree)).not.toMatch(/reject/i);
    await act(async () => byTestID(tree, 'UpdateSentBackApplication').props.onPress());
    expect(mockNavigation.navigate).toHaveBeenCalledWith('JoinGeneralPublicApplicationScreen', {
      sentBack: { part: 'photo', reason: 'Photo is missing or not a real person' },
    });
  });

  it('asks to record the video again when that was sent back', async () => {
    republic({ sentBack: { field: 'video', reason: 'Video is missing or incomplete', at: '2026-11-30T12:00:00Z' } });
    const tree = await render(<ApplicationSentBack />);
    expect(text(tree)).toContain('Update your video and publish it again.');
    expect(text(tree)).toContain('Record your video again');
  });

  it('shows nothing when nothing was sent back, or the Republic cannot be reached', async () => {
    republic();
    expect((await render(<ApplicationSentBack />)).toJSON()).toBeNull();
    mockGet.mockRejectedValue(new Error('offline'));
    expect((await render(<ApplicationSentBack />)).toJSON()).toBeNull();
  });

  it('does not ask for a citizen', async () => {
    republic({ sentBack: PHOTO_SENT_BACK });
    expect((await render(<ApplicationSentBack skip />)).toJSON()).toBeNull();
    expect(mockGet).not.toHaveBeenCalled();
  });
});

describe('the application page after a send-back', () => {
  const wallet = { civic: true, _getExternalAddressByIndex: () => ME };
  const open = () =>
    render(
      <BlueStorageContext.Provider value={{ wallets: [wallet] }}>
        <ApplicationPage />
      </BlueStorageContext.Provider>,
    );
  const shownPhoto = tree => tree.root.findAll(node => node.type === 'Image' && node.props.source?.uri === OLD_PHOTO);

  it('says what to fix, and asks for a new photo instead of reusing the one sent back', async () => {
    mockDraft = {
      firstName: 'Ada',
      lastName: 'Vance',
      displayName: 'Ada',
      bio: 'Hello',
      photo: OLD_PHOTO,
      video: OLD_VIDEO,
      publication: { status: 'submitted', txid: 'ab'.repeat(32) },
    };
    republic({
      sentBack: PHOTO_SENT_BACK,
      citizen: { firstname: 'Ada', lastname: 'Vance', avatar_link: null, liveness_link: OLD_VIDEO },
    });
    const tree = await open();
    expect(text(tree)).toContain('Your application was sent back: Photo is missing or not a real person.');
    expect(text(tree)).toContain('take a new photo');
    expect(shownPhoto(tree)).toHaveLength(0);
    expect(mockSaveDraft).toHaveBeenCalledWith(ME, { photo: null, publication: null });
    expect(mockDraft.publication).toBeNull();
    expect(mockDraft.video).toBe(OLD_VIDEO);
  });

  it('keeps the saved photo when the Republic still has it', async () => {
    mockDraft = { photo: OLD_PHOTO, video: OLD_VIDEO, publication: { status: 'submitted', txid: 'ab'.repeat(32) } };
    republic({ citizen: { firstname: 'Ada', lastname: 'Vance', avatar_link: OLD_PHOTO, liveness_link: OLD_VIDEO } });
    const tree = await open();
    expect(shownPhoto(tree).length).toBeGreaterThan(0);
    expect(tree.root.findAll(node => node.props.testID === 'ApplicationSentBackNote')).toHaveLength(0);
    expect(mockDraft.publication).toEqual({ status: 'submitted', txid: 'ab'.repeat(32) });
  });

  it('keeps the saved photo while the Republic cannot be reached', async () => {
    mockDraft = { photo: OLD_PHOTO, publication: { status: 'submitted' } };
    mockGet.mockRejectedValue(new Error('offline'));
    mockPost.mockRejectedValue(new Error('offline'));
    const tree = await open();
    expect(shownPhoto(tree).length).toBeGreaterThan(0);
    expect(mockSaveDraft).not.toHaveBeenCalledWith(ME, expect.objectContaining({ photo: null }));
  });

  it("shows what Home's card said before the Republic answers", async () => {
    mockParams = { sentBack: { part: 'video', reason: 'Video is missing or incomplete' } };
    mockGet.mockImplementation(() => new Promise(() => {}));
    mockPost.mockImplementation(() => new Promise(() => {}));
    const tree = await open();
    expect(text(tree)).toContain('Update your video and publish it again.');
    expect(text(tree)).toContain('Tap Next step to record your video again.');
  });
});
