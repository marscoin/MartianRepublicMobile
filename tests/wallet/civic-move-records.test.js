// Citizen-approved moves: the request record, approvals and objections, and
// reading requests and the to-do list. Signing is real; the network is fake.
import * as bitcoin from 'bitcoinjs-lib';
import * as bitcoinMessage from 'bitcoinjs-message';
import { Marscoin } from '../../blue_modules/constants';
import { MarsElectrumWallet } from '../../screen/wallets/mars-wallet';
import { civicMoveMessage } from '../../blue_modules/wallet-move';
import {
  CIVIC_TODO_URL,
  MOVE_REQUESTS_URL,
  fetchCivicTodo,
  fetchMoveRequest,
  fetchMoveRequests,
  moveRequestData,
  moveVoteRecord,
  prepareMoveRequest,
  prepareMoveVote,
} from '../../blue_modules/civic-move-records';

jest.mock('../../class', () => ({ HDLegacyP2PKHWallet: class {} }));
jest.mock('../../class/wallets/abstract-hd-electrum-wallet', () => ({
  AbstractHDElectrumWallet: { defaultRBFSequence: 0xfffffffd },
}));
jest.mock('../../blue_modules/MARSConnection', () => ({
  getTransactionsByAddress: jest.fn(async () => []),
}));
jest.mock('../../class/rng', () => ({ randomBytes: async size => require('crypto').randomBytes(size) }));

jest.setTimeout(180000);

// Public BIP39 test vectors. Never use these mnemonics for funds.
const OLD_WORDS = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const NEW_WORDS = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const network = Marscoin.mainnet;
const TXID = 'ab'.repeat(32);
const CID = 'Qm' + 'a'.repeat(44);

let counter = 0;
// A wallet with one coin on its first address, as the network would report it.
function fundedWallet(words, civic = false, value = 5e8) {
  const wallet = new MarsElectrumWallet();
  wallet.setSecret(words);
  if (civic) wallet.setCivic();
  const address = wallet._getExternalAddressByIndex(0);
  const funding = new bitcoin.Transaction();
  funding.addInput(Buffer.alloc(32, ++counter), 0);
  funding.addOutput(bitcoin.address.toOutputScript(address, network), value);
  const utxo = { txId: funding.getId(), vout: 0, value, address };
  wallet.fetchBalance = jest.fn(async () => {});
  wallet.fetchUtxo = jest.fn(async () => {});
  wallet.getUtxo = () => [utxo];
  wallet.getTxHex = jest.fn(async () => funding.toHex());
  return wallet;
}
const drafts = () => {
  const store = new Map();
  return {
    readDraft: async address => store.get(address) || {},
    saveDraft: async (address, changes) => store.set(address, { ...(store.get(address) || {}), ...changes }),
  };
};
const opReturn = txHex => {
  const out = bitcoin.Transaction.fromHex(txHex).outs.find(output => output.value === 0);
  return Buffer.from(bitcoin.script.decompile(out.script)[1]).toString('utf8');
};

describe('the move request', () => {
  it('names both addresses, is signed by both wallets and keeps a short note', () => {
    const oldWallet = fundedWallet(OLD_WORDS, true);
    const newWallet = fundedWallet(NEW_WORDS);
    const data = moveRequestData({ oldWallet, newWallet, note: `  ${'n'.repeat(300)}  `, now: 1795200000000 });
    expect(data).toMatchObject({ type: 'civic-move', version: 1, t: 1795200000 });
    const message = civicMoveMessage(data.old, data.new, data.t);
    expect(bitcoinMessage.verify(message, data.old, data.sig_old)).toBe(true);
    expect(bitcoinMessage.verify(message, data.new, data.sig_new)).toBe(true);
    expect(data.note).toHaveLength(200);
    expect(moveRequestData({ oldWallet, newWallet }).note).toBeUndefined();
  });

  it('is sent from the new wallet, which pays the fee, as MV_<cid>', async () => {
    const oldWallet = fundedWallet(OLD_WORDS, true);
    const newWallet = fundedWallet(NEW_WORDS);
    const pin = jest.fn(async () => CID);
    const publication = await prepareMoveRequest({ oldWallet, newWallet, feeRate: 10, pin, ...drafts() });
    expect(opReturn(publication.txHex)).toBe(`MV_${CID}`);
    expect(publication.address).toBe(newWallet._getExternalAddressByIndex(0));
    const [payload, address] = pin.mock.calls[0];
    expect(address).toBe(newWallet._getExternalAddressByIndex(0));
    expect(payload.data.new).toBe(newWallet._getExternalAddressByIndex(0));
    // Every input belongs to the new wallet, and excess change (> 0.01 MARS
    // dust reserve) is routed to a fresh internal HD address (WO-003).
    const tx = bitcoin.Transaction.fromHex(publication.txHex);
    expect(tx.ins).toHaveLength(1);
    const outAddrs = tx.outs
      .filter(o => o.value > 0)
      .map(o => ({ addr: bitcoin.address.fromOutputScript(o.script, network), value: o.value }));
    expect(outAddrs).toContainEqual({ addr: newWallet._getExternalAddressByIndex(0), value: 1000000 });
    expect(outAddrs.some(o => o.addr === newWallet._getInternalAddressByIndex(0) && o.value > 498000000)).toBe(true);
    expect(newWallet.getTxHex).toHaveBeenCalled();
    expect(oldWallet.getTxHex).not.toHaveBeenCalled();
  });
});

describe('approving or objecting', () => {
  it('writes MA_ or MX_ with the request txid', () => {
    expect(moveVoteRecord(TXID, true)).toBe(`MA_${TXID}`);
    expect(moveVoteRecord(TXID, false)).toBe(`MX_${TXID}`);
    expect(`MA_${TXID}`).toHaveLength(67);
    expect(() => moveVoteRecord('nope', true)).toThrow('not known');
  });

  it('sends the record from the civic wallet and routes excess change to internal HD', async () => {
    const civic = fundedWallet(NEW_WORDS, true);
    const vote = await prepareMoveVote({ wallet: civic, txid: TXID, approve: true, feeRate: 10, ...drafts() });
    expect(opReturn(vote.txHex)).toBe(`MA_${TXID}`);
    expect(vote.address).toBe(civic._getExternalAddressByIndex(0));
    const tx = bitcoin.Transaction.fromHex(vote.txHex);
    const outAddrs = tx.outs
      .filter(o => o.value > 0)
      .map(o => ({ addr: bitcoin.address.fromOutputScript(o.script, network), value: o.value }));
    expect(outAddrs).toContainEqual({ addr: civic._getExternalAddressByIndex(0), value: 1000000 });
    expect(outAddrs.some(o => o.addr === civic._getInternalAddressByIndex(0) && o.value > 498000000)).toBe(true);
  });

  it('refuses a wallet that is not civic, and a move of one’s own identity', async () => {
    const plain = fundedWallet(NEW_WORDS);
    await expect(prepareMoveVote({ wallet: plain, txid: TXID, approve: true, feeRate: 10, ...drafts() })).rejects.toThrow('civic wallet');
    const civic = fundedWallet(NEW_WORDS, true);
    const own = { old: civic._getExternalAddressByIndex(0), new: 'Mx' };
    await expect(prepareMoveVote({ wallet: civic, txid: TXID, approve: true, subject: own, feeRate: 10, ...drafts() })).rejects.toThrow(
      'your own identity',
    );
  });
});

describe('reading from the Republic', () => {
  const OLD = 'MLVcSocnecoZqXuk8Hy7DXvXHmnSwcBj4J';
  const NEW = 'MCAdBqiKqfjK8dJYfADDyRvsrp8MTKGkdV';
  const request = {
    txid: TXID,
    old: OLD,
    new: NEW,
    user: { id: 1633, name: 'Lennart', avatar: 'http://insecure.example/a.png' },
    approvals: 1,
    objections: 0,
    needed: 2,
    status: 'pending',
    my_vote: null,
    window_ends_at: '2026-12-02T10:00:00Z',
  };

  it('keeps only well-formed requests and never trusts odd links', async () => {
    const get = jest.fn(async () => ({ data: [request, { txid: 'bad' }] }));
    const list = await fetchMoveRequests({ token: 'tok', get });
    expect(get).toHaveBeenCalledWith(MOVE_REQUESTS_URL, expect.objectContaining({ headers: { Authorization: 'Bearer tok' } }));
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ txid: TXID, old: OLD, new: NEW, approvals: 1, needed: 2, status: 'pending', myVote: null });
    expect(list[0].user.avatar).toBeNull();
  });

  it('reads one request by txid without a session', async () => {
    const get = jest.fn(async () => ({ data: { ...request, status: 'applied' } }));
    await expect(fetchMoveRequest({ txid: TXID, get })).resolves.toMatchObject({ status: 'applied' });
    expect(get).toHaveBeenCalledWith(`${MOVE_REQUESTS_URL}/${TXID}`, expect.any(Object));
    await expect(fetchMoveRequest({ txid: '../x', get })).rejects.toThrow('not known');
  });

  it('reads the to-do list and drops kinds it does not know', async () => {
    const get = jest.fn(async () => ({
      data: [
        { kind: 'approve-move', title: 'Lennart is moving his identity', ref: TXID, due_at: '2026-12-02T10:00:00Z' },
        { kind: 'mine-bitcoin', title: 'x', ref: 'y' },
        { kind: 'vote', title: 'Proposal 12 closes today', ref: '12' },
      ],
    }));
    const todo = await fetchCivicTodo({ token: 'tok', get });
    expect(get).toHaveBeenCalledWith(CIVIC_TODO_URL, expect.any(Object));
    expect(todo.map(item => item.kind)).toEqual(['approve-move', 'vote']);
  });
});
