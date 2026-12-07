// Citizen-approved civic identity moves (docs/CIVIC_MOVE_SPEC.md).
//
// The person moving publishes a request, MV_<cid>, from their NEW wallet: the
// record names the old and the new address and carries signatures from both.
// Other citizens approve (MA_<txid>) or object (MX_<txid>) from their civic
// wallets. The Republic's tracker applies the move after the challenge window
// once enough citizens have approved. No server decides it.
import * as bitcoin from 'bitcoinjs-lib';
import { buildCivicMoveRequest, civicAddressOf } from './wallet-move';
import { prepareCivicPublication } from './citizenship-publication';
import { resolveCivicRecordOutputs } from './civic-savings';

export const MOVE_REQUESTS_URL = 'https://martianrepublic.org/api/civic/move-requests';
export const CIVIC_TODO_URL = 'https://martianrepublic.org/api/civic/todo';
const TXID = /^[0-9a-f]{64}$/;
const ADDRESS = /^M[1-9A-HJ-NP-Za-km-z]{25,34}$/;
const NOTE_MAX = 200;

/** The JSON pinned for a move request. */
export function moveRequestData({ oldWallet, newWallet, note = '', now = Date.now() }) {
  const signed = buildCivicMoveRequest({ oldWallet, newWallet, now });
  const data = {
    type: 'civic-move',
    version: 1,
    old: signed.old_address,
    new: signed.new_address,
    t: signed.t,
    sig_old: signed.sig_old,
    sig_new: signed.sig_new,
  };
  const trimmed = typeof note === 'string' ? note.trim().slice(0, NOTE_MAX) : '';
  if (trimmed) data.note = trimmed;
  return data;
}

/**
 * The request, signed and ready to send from the new wallet (which pays the
 * fee). Drafts work as for applications: a retry reuses the same transaction.
 */
export function prepareMoveRequest({ oldWallet, newWallet, note, now, ...options }) {
  const data = moveRequestData({ oldWallet, newWallet, note, now });
  return prepareCivicPublication({ ...options, wallet: newWallet, data, prefix: 'MV_', fromNewWallet: true });
}

/** MA_<txid> to approve a move request, MX_<txid> to object. */
export function moveVoteRecord(txid, approve) {
  if (!TXID.test(txid || '')) throw new Error('This move request is not known.');
  return `${approve ? 'MA_' : 'MX_'}${txid}`;
}

/**
 * An approval or objection, signed by the civic wallet and ready to send. The
 * record fits in the transaction itself, so nothing is uploaded.
 */
export async function prepareMoveVote({ wallet, txid, approve, subject, feeRate, readDraft, saveDraft }) {
  if (!wallet?.civic) throw new Error('Restore your civic wallet before approving a move.');
  const address = civicAddressOf(wallet);
  if (subject && (subject.old === address || subject.new === address)) throw new Error('You cannot approve a move of your own identity.');
  if (!Number.isFinite(feeRate) || feeRate <= 0) throw new Error('Unable to determine the network fee. Try again.');
  const record = moveVoteRecord(txid, approve);
  const draft = await readDraft(address);
  if (draft.publication?.status === 'pending' || draft.publication?.status === 'submitted') {
    if (draft.publication.record === record) return draft.publication;
  }
  await wallet.fetchUtxo();
  const utxos = wallet.getUtxo().filter(input => input.address === address);
  if (!utxos.length) throw new Error('Receive a little Marscoin in your civic wallet to cover the network fee.');
  const { targets, changeAddress } = await resolveCivicRecordOutputs({
    wallet,
    utxos,
    civicAddress: address,
    feeRate,
  });
  const { tx, fee } = await wallet.createTransaction(utxos, targets, feeRate, changeAddress, 0xffffffff, false, undefined, record);
  const out = tx.outs.find(output => output.value === 0);
  const payload = out && bitcoin.script.decompile(out.script);
  if (!payload || payload[0] !== bitcoin.opcodes.OP_RETURN || Buffer.from(payload[1]).toString('utf8') !== record) {
    throw new Error('The approval could not be put together. Try again.');
  }
  const publication = { address, record, fingerprint: record, txHex: tx.toHex(), txid: tx.getId(), fee, status: 'prepared' };
  await saveDraft(address, { publication });
  return publication;
}

// ------------------------------------------------------------- reading

const cleanRequest = item => {
  if (!item || !TXID.test(item.txid || '') || !ADDRESS.test(item.old || '') || !ADDRESS.test(item.new || '')) return null;
  const count = value => (Number.isSafeInteger(value) && value >= 0 ? value : 0);
  return {
    txid: item.txid,
    old: item.old,
    new: item.new,
    user: {
      id: item.user?.id ?? null,
      name: typeof item.user?.name === 'string' ? item.user.name.slice(0, 80) : 'A citizen',
      avatar: typeof item.user?.avatar === 'string' && item.user.avatar.startsWith('https://') ? item.user.avatar : null,
    },
    note: typeof item.note === 'string' ? item.note.slice(0, NOTE_MAX) : '',
    requestedAt: typeof item.requested_at === 'string' ? item.requested_at : null,
    windowEndsAt: typeof item.window_ends_at === 'string' ? item.window_ends_at : null,
    approvals: count(item.approvals),
    objections: count(item.objections),
    needed: count(item.needed),
    status: ['pending', 'contested', 'applied', 'rejected', 'expired'].includes(item.status) ? item.status : 'pending',
    myVote: ['approve', 'object'].includes(item.my_vote) ? item.my_vote : null,
  };
};

/** Move requests this citizen may act on (signed in). */
export async function fetchMoveRequests({ token, get }) {
  const response = await get(MOVE_REQUESTS_URL, { headers: { Authorization: `Bearer ${token}` }, timeout: 15000 });
  return (Array.isArray(response?.data) ? response.data : []).map(cleanRequest).filter(Boolean);
}

/** One move request, by its txid (no sign-in). */
export async function fetchMoveRequest({ txid, get }) {
  if (!TXID.test(txid || '')) throw new Error('This move request is not known.');
  const response = await get(`${MOVE_REQUESTS_URL}/${txid}`, { timeout: 15000 });
  return cleanRequest(response?.data);
}

const TODO_KINDS = ['approve-move', 'vote', 'endorse'];

/** The citizen's top actions, most urgent first (signed in). */
export async function fetchCivicTodo({ token, get }) {
  const response = await get(CIVIC_TODO_URL, { headers: { Authorization: `Bearer ${token}` }, timeout: 15000 });
  return (Array.isArray(response?.data) ? response.data : [])
    .filter(item => item && TODO_KINDS.includes(item.kind) && typeof item.title === 'string' && typeof item.ref === 'string')
    .map(item => ({
      kind: item.kind,
      title: item.title.slice(0, 120),
      detail: typeof item.detail === 'string' ? item.detail.slice(0, 200) : '',
      dueAt: typeof item.due_at === 'string' ? item.due_at : null,
      ref: item.ref.slice(0, 100),
    }));
}
