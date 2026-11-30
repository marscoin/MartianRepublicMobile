import { createRecordBackup, restoreMissing } from '../../blue_modules/swap/record-backup';

// An in-memory keychain with react-native-keychain's calls.
function keychain() {
  const items = new Map();
  return {
    items,
    ACCESSIBLE: { AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 'AccessibleAfterFirstUnlockThisDeviceOnly' },
    setGenericPassword: jest.fn(async (username, password, options) => {
      items.set(options.service, { username, password, options });
      return { service: options.service };
    }),
    getGenericPassword: jest.fn(async options => items.get(options.service) || false),
  };
}

const record = (id, extra = {}) => ({ id, createdAt: 1794000000, state: 'btc_sent', walletId: 'wallet-1', ...extra });

describe('swap records kept in the keychain', () => {
  it('keeps what the engine may still act on, on this device only, newest first', async () => {
    const chain = keychain();
    const backup = createRecordBackup({ keychain: chain, service: 'test.swaps', keep: item => item.state !== 'completed', limit: 2 });
    await backup.write([
      record('old', { createdAt: 1 }),
      record('done', { state: 'completed' }),
      record('new', { createdAt: 3, lastProblem: 'offline', lockProgress: { seen: true }, watchProblem: 'x', error: 'Kept.' }),
      record('mid', { createdAt: 2 }),
    ]);
    const saved = chain.items.get('test.swaps');
    expect(saved.options.accessible).toBe('AccessibleAfterFirstUnlockThisDeviceOnly');
    const list = JSON.parse(saved.password);
    expect(list.map(item => item.id)).toEqual(['new', 'mid']);
    // Progress notes are rebuilt on the next pass; the rest is kept as it was.
    expect(list[0]).toEqual(record('new', { createdAt: 3, error: 'Kept.' }));
    expect(await backup.read()).toEqual(list);
  });

  it('writes only when something changed, and never lets an older copy land last', async () => {
    const chain = keychain();
    let release;
    chain.setGenericPassword.mockImplementationOnce(async (username, password, options) => {
      await new Promise(resolve => (release = resolve));
      chain.items.set(options.service, { username, password, options });
      return true;
    });
    const backup = createRecordBackup({ keychain: chain, service: 'test.swaps', keep: () => true });
    const first = backup.write([record('a', { state: 'waiting_mars' })]);
    backup.write([record('a', { state: 'ready_to_pay' })]);
    const last = backup.write([record('a', { state: 'btc_sent' })]);
    release();
    await Promise.all([first, last]);
    expect(JSON.parse(chain.items.get('test.swaps').password)[0].state).toBe('btc_sent');
    expect(chain.setGenericPassword).toHaveBeenCalledTimes(2); // the middle copy was never needed
    await backup.write([record('a', { state: 'btc_sent', lastProblem: 'offline' })]);
    expect(chain.setGenericPassword).toHaveBeenCalledTimes(2);
  });

  it('reports a backup the keychain refused', async () => {
    const chain = keychain();
    chain.setGenericPassword.mockResolvedValueOnce(false);
    const backup = createRecordBackup({ keychain: chain, service: 'test.swaps', keep: () => true });
    await expect(backup.write([record('a')])).rejects.toThrow('could not be saved');
    await backup.write([record('a')]);
    expect(chain.items.has('test.swaps')).toBe(true);
  });

  it('restores only the records the local store has lost', async () => {
    const chain = keychain();
    const backup = createRecordBackup({ keychain: chain, service: 'test.swaps', keep: () => true });
    await backup.write([record('lost', { btcLocktime: 975024 }), record('here', { state: 'waiting_mars' })]);
    const local = new Map([['here', record('here', { state: 'btc_sent' })]]);
    expect(await restoreMissing(local, backup)).toBe(1);
    expect(local.get('lost')).toMatchObject({ btcLocktime: 975024 });
    expect(local.get('here').state).toBe('btc_sent'); // the local copy is never older
    expect(await restoreMissing(local, backup)).toBe(0);
  });

  it('treats a missing or unreadable backup as empty', async () => {
    const chain = keychain();
    const backup = createRecordBackup({ keychain: chain, service: 'test.swaps', keep: () => true });
    expect(await backup.read()).toEqual([]);
    chain.items.set('test.swaps', { password: 'not json' });
    expect(await backup.read()).toEqual([]);
    chain.items.set('test.swaps', { password: JSON.stringify([null, 7, { id: 'ok' }, { id: 3 }]) });
    expect(await backup.read()).toEqual([{ id: 'ok' }]);
  });
});
