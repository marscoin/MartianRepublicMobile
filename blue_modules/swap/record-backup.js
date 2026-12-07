// A second copy of swap records, in the keychain.
//
// Records live in AsyncStorage, which deleting the app wipes. The wallets live
// in the keychain, which on iOS survives it, so after a reinstall the wallet
// comes back but its swaps did not. The swap keys come from the recovery
// phrase, but the rest of a contract does not: the seller's key, the payment
// hash and the time locks come from the offer, and without them the Bitcoin
// in a contract cannot be taken back after its time lock, nor the Marscoin
// claimed or (for a seller) reclaimed.
//
// So every record an engine may still act on is copied to the keychain too,
// and any the local store has lost are put back when it loads. Records hold no
// private keys and no secret of our own; the keychain keeps them on this
// device only (not in backups to another one), as it does the wallets.

export const SWAP_BACKUP_SERVICE = 'org.martianrepublic.swaps.backup.v1';
export const MAKER_BACKUP_SERVICE = 'org.martianrepublic.maker.backup.v1';

// Progress notes rebuilt on the next pass; leaving them out saves rewriting
// the keychain every time they change.
const TRANSIENT = ['lastProblem', 'lockProgress', 'watchProblem'];

// `keep(record)`: whether an engine may still act on it. At most `limit`
// records, newest first, are kept.
export function createRecordBackup({ keychain, service, keep, limit = 40 }) {
  const options = { service, accessible: keychain.ACCESSIBLE?.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };
  let written = null;
  let latest = null;
  let flushing = null;

  async function writeNow(records) {
    const kept = records
      .filter(keep)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, limit)
      .map(record => {
        const copy = { ...record };
        for (const key of TRANSIENT) delete copy[key];
        return copy;
      });
    const text = JSON.stringify(kept);
    if (text === written) return;
    if (!(await keychain.setGenericPassword('records', text, options))) throw new Error('The swap backup could not be saved.');
    written = text;
  }

  return {
    async read() {
      const found = await keychain.getGenericPassword(options);
      if (!found || typeof found.password !== 'string') return [];
      let list;
      try {
        list = JSON.parse(found.password);
      } catch {
        return [];
      }
      return Array.isArray(list) ? list.filter(item => item && typeof item === 'object' && typeof item.id === 'string') : [];
    },

    // Writes one at a time, always the latest records, so an older copy can
    // never land after a newer one.
    write(records) {
      latest = records;
      flushing =
        flushing ||
        (async () => {
          try {
            while (latest) {
              const next = latest;
              latest = null;
              await writeNow(next);
            }
          } finally {
            flushing = null;
          }
        })();
      return flushing;
    },
  };
}

// Puts back into `map` (id -> record) every backed-up record it lacks, and
// returns how many. A record still in the local store is never replaced: the
// local copy is written first, so it is never the older one.
export async function restoreMissing(map, backup) {
  let restored = 0;
  for (const record of await backup.read()) {
    if (map.has(record.id)) continue;
    map.set(record.id, record);
    restored++;
  }
  return restored;
}
