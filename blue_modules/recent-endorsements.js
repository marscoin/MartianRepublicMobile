// Endorsements this phone sent that the chain has not confirmed yet. The
// Republic lists an applicant on a citizen's to-do until their endorsement is
// mined and tracked, so without this Home would offer the same applicant
// again right after the citizen endorsed them.
//
// Kept per civic address: another identity on the same phone has its own.
// An entry is forgotten after a day, or as soon as the Republic stops listing
// that applicant. Public facts, not secrets, so ordinary app storage.
import AsyncStorage from '@react-native-async-storage/async-storage';

export const RECENT_ENDORSEMENTS_KEY = 'org.martianrepublic.recent-endorsements.v1';
export const REMEMBER_MS = 24 * 60 * 60 * 1000;

const readAll = async () => {
  try {
    const saved = JSON.parse(await AsyncStorage.getItem(RECENT_ENDORSEMENTS_KEY));
    return saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
  } catch {
    return {};
  }
};

const fresh = (entries, now) =>
  (Array.isArray(entries) ? entries : []).filter(
    entry =>
      entry &&
      typeof entry.recipient === 'string' &&
      typeof entry.txid === 'string' &&
      Number.isFinite(entry.at) &&
      entry.at <= now &&
      now - entry.at < REMEMBER_MS,
  );

// Every address's entries younger than a day; addresses left empty are dropped.
const prune = (all, now) =>
  Object.fromEntries(
    Object.entries(all)
      .map(([address, entries]) => [address, fresh(entries, now)])
      .filter(([, entries]) => entries.length),
  );

// Resolves true when it was saved. Never throws: an endorsement is sent either way.
export async function rememberEndorsement(civicAddress, { recipient, txid } = {}, now = Date.now()) {
  if (!civicAddress || typeof recipient !== 'string' || !recipient || typeof txid !== 'string' || !txid) return false;
  try {
    const all = prune(await readAll(), now);
    all[civicAddress] = [...(all[civicAddress] || []).filter(entry => entry.recipient !== recipient), { recipient, txid, at: now }];
    await AsyncStorage.setItem(RECENT_ENDORSEMENTS_KEY, JSON.stringify(all));
    return true;
  } catch {
    return false;
  }
}

// The endorsements still waiting for the chain. `listed` is the civic
// addresses the Republic still lists on the to-do; when given, the others are
// forgotten. Without it (the to-do could not be fetched) only age counts.
export async function recentEndorsements(civicAddress, { listed, now = Date.now() } = {}) {
  if (!civicAddress) return [];
  try {
    const all = await readAll();
    const saved = Array.isArray(all[civicAddress]) ? all[civicAddress] : [];
    let kept = fresh(saved, now);
    if (Array.isArray(listed)) kept = kept.filter(entry => listed.includes(entry.recipient));
    if (kept.length !== saved.length) {
      if (kept.length) all[civicAddress] = kept;
      else delete all[civicAddress];
      await AsyncStorage.setItem(RECENT_ENDORSEMENTS_KEY, JSON.stringify(all));
    }
    return kept;
  } catch {
    return [];
  }
}
