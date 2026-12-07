// Move to a new wallet: coin moves, the signed civic move request, the
// Republic's answers and the civic switch. The network is a fake in this file;
// BIP39, BIP32, secp256k1, message signing and transaction signing are real.
import * as bitcoin from 'bitcoinjs-lib';
import * as bitcoinMessage from 'bitcoinjs-message';
import { Marscoin } from '../../blue_modules/constants';
import { MarsElectrumWallet } from '../../screen/wallets/mars-wallet';
import {
  CIVIC_LABEL,
  CIVIC_MOVE_URL,
  DUST_LIMIT,
  MAX_MOVE_INPUTS,
  MOVED_LABEL,
  buildCivicMoveRequest,
  buildCoinMove,
  civicAddressOf,
  civicMoveMessage,
  civicMoveStatus,
  maxMoveFee,
  planCoinMoves,
  requestCivicMove,
  orderAfterMove,
  switchCivicWallet,
  verifyCoinMove,
} from '../../blue_modules/wallet-move';

jest.mock('../../class', () => ({ HDLegacyP2PKHWallet: class {} }));
jest.mock('../../class/wallets/abstract-hd-electrum-wallet', () => ({
  AbstractHDElectrumWallet: { defaultRBFSequence: 0xfffffffd },
}));
// The wallet's own network module must never be reached from here.
jest.mock('../../blue_modules/MARSConnection', () => ({}));
jest.mock('../../class/rng', () => ({ randomBytes: async size => require('crypto').randomBytes(size) }));

// Key derivation and signing run in plain JavaScript here and are slow.
jest.setTimeout(180000);

// Public BIP39 test vectors. Never use these mnemonics for funds.
const OLD_WORDS = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const NEW_WORDS = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const network = Marscoin.mainnet;

const walletFrom = words => {
  const wallet = new MarsElectrumWallet();
  wallet.setSecret(words);
  // The base class that carries labels is mocked out in this file.
  wallet.setLabel = function (label) {
    this.label = label;
    return this;
  };
  wallet.getLabel = function () {
    return this.label;
  };
  return wallet;
};

let counter = 0;
function fundingTx(address, value) {
  const tx = new bitcoin.Transaction();
  tx.addInput(Buffer.alloc(32, ++counter % 250), counter);
  tx.addOutput(bitcoin.address.toOutputScript(address, network), value);
  return tx;
}

// The old wallet holding the given coin values on its first receive address,
// with the funding transactions available as its own wallet would fetch them.
function fundedOldWallet(values) {
  const wallet = walletFrom(OLD_WORDS);
  const address = wallet._getExternalAddressByIndex(0);
  const transactions = new Map();
  const utxos = values.map(value => {
    const tx = fundingTx(address, value);
    transactions.set(tx.getId(), tx);
    return { txId: tx.getId(), vout: 0, value, address };
  });
  wallet.getTxHex = jest.fn(async txid => transactions.get(txid).toHex());
  return { wallet, utxos, transactions };
}

describe('the civic move request', () => {
  it('uses the exact words the Republic checks', () => {
    expect(civicMoveMessage('Mold', 'Mnew', 1795200000)).toBe('Martian Republic civic move: Mold -> Mnew at 1795200000');
  });

  it('is signed by the old identity and by the new wallet over the same words', () => {
    const oldWallet = walletFrom(OLD_WORDS);
    const newWallet = walletFrom(NEW_WORDS);
    const request = buildCivicMoveRequest({ oldWallet, newWallet, now: 1795200000123 });
    expect(request.old_address).toBe(civicAddressOf(oldWallet));
    expect(request.new_address).toBe(civicAddressOf(newWallet));
    expect(request.old_address).toMatch(/^M/);
    expect(request.t).toBe(1795200000);
    const message = civicMoveMessage(request.old_address, request.new_address, request.t);
    expect(bitcoinMessage.verify(message, request.old_address, request.sig_old)).toBe(true);
    expect(bitcoinMessage.verify(message, request.new_address, request.sig_new)).toBe(true);
    expect(bitcoinMessage.verify(message, request.new_address, request.sig_old)).toBe(false);
  });

  it('refuses to move an identity onto itself', () => {
    const wallet = walletFrom(OLD_WORDS);
    expect(() => buildCivicMoveRequest({ oldWallet: wallet, newWallet: walletFrom(OLD_WORDS) })).toThrow('Choose a new wallet');
  });
});

describe('asking the Republic', () => {
  const request = { old_address: 'Mold', new_address: 'Mnew', t: 1, sig_old: 'a', sig_new: 'b' };
  const ref = 'ab'.repeat(16);

  it('sends the request with the old identity’s session and returns the email hint', async () => {
    const post = jest.fn(async () => ({ data: { status: 'awaiting_email', ref, email_hint: 'l***@g***.com' } }));
    await expect(requestCivicMove({ request, token: 'tok', post })).resolves.toEqual({
      status: 'awaiting_email',
      ref,
      emailHint: 'l***@g***.com',
    });
    expect(post).toHaveBeenCalledWith(CIVIC_MOVE_URL, request, expect.objectContaining({ headers: { Authorization: 'Bearer tok' } }));
  });

  it('accepts manual review for accounts without an email', async () => {
    const post = jest.fn(async () => ({ data: { status: 'manual_review', ref } }));
    await expect(requestCivicMove({ request, token: 'tok', post })).resolves.toMatchObject({ status: 'manual_review', emailHint: '' });
  });

  it.each([
    [409, { error: 'That address belongs to another account.' }, 'MOVE_TAKEN', 'That address belongs to another account.'],
    [422, { error: 'The signature does not match.' }, 'MOVE_REFUSED', 'The signature does not match.'],
    [429, {}, 'MOVE_BUSY', 'Too many requests'],
    [401, {}, 'MOVE_SESSION', 'session has ended'],
    [500, {}, 'MOVE_NETWORK', 'could not be reached'],
  ])('explains an HTTP %s', async (status, data, code, text) => {
    const post = jest.fn(async () => {
      throw Object.assign(new Error('Request failed'), { response: { status, data } });
    });
    await expect(requestCivicMove({ request, token: 'tok', post })).rejects.toMatchObject({ code, message: expect.stringContaining(text) });
  });

  it('does not trust an answer it cannot read', async () => {
    const post = jest.fn(async () => ({ data: { status: 'confirmed', ref } }));
    await expect(requestCivicMove({ request, token: 'tok', post })).rejects.toMatchObject({ code: 'MOVE_NETWORK' });
    const badRef = jest.fn(async () => ({ data: { status: 'awaiting_email', ref: '../x' } }));
    await expect(requestCivicMove({ request, token: 'tok', post: badRef })).rejects.toMatchObject({ code: 'MOVE_NETWORK' });
  });

  it('reads where the move stands, without a session', async () => {
    const get = jest.fn(async () => ({ data: { status: 'confirmed', new_address: 'Mnew' } }));
    await expect(civicMoveStatus({ ref, get, newAddress: 'Mnew' })).resolves.toBe('confirmed');
    expect(get).toHaveBeenCalledWith(`${CIVIC_MOVE_URL}/${ref}`, expect.any(Object));
  });

  it('stops when the Republic names a different new address', async () => {
    const get = jest.fn(async () => ({ data: { status: 'confirmed', new_address: 'Msomeone' } }));
    await expect(civicMoveStatus({ ref, get, newAddress: 'Mnew' })).rejects.toMatchObject({ code: 'MOVE_MISMATCH' });
  });

  it('never builds a status URL from an unexpected reference', async () => {
    const get = jest.fn();
    await expect(civicMoveStatus({ ref: '../../admin', get })).rejects.toMatchObject({ code: 'MOVE_REF' });
    expect(get).not.toHaveBeenCalled();
  });
});

describe('planning the coin moves', () => {
  const destination = () => civicAddressOf(walletFrom(NEW_WORDS));

  it('moves everything to the new wallet in one transaction, minus the fee', () => {
    const { wallet, utxos } = fundedOldWallet([5e8, 2e8, 3e8]);
    const plan = planCoinMoves({ wallet, utxos, destination: destination(), feeRate: 10 });
    expect(plan.moves).toHaveLength(1);
    const [move] = plan.moves;
    expect(move.coins.map(coin => coin.value)).toEqual([5e8, 3e8, 2e8]);
    expect(move.total).toBe(10e8);
    expect(move.amount + move.fee).toBe(10e8);
    expect(move.fee).toBeGreaterThan(0);
    expect(move.fee).toBeLessThanOrEqual(maxMoveFee(10e8));
    expect(plan.left).toBe(0);
  });

  it('splits many coins into moves of at most the input limit, largest first', () => {
    const values = Array.from({ length: MAX_MOVE_INPUTS + 30 }, (_, i) => 1e6 + i * 1000);
    const { wallet, utxos } = fundedOldWallet(values);
    const plan = planCoinMoves({ wallet, utxos, destination: destination(), feeRate: 1 });
    expect(plan.moves.map(move => move.coins.length)).toEqual([MAX_MOVE_INPUTS, 30]);
    expect(plan.moves[0].coins[0].value).toBe(Math.max(...values));
    expect(plan.total).toBe(values.reduce((a, b) => a + b, 0));
  });

  it('leaves behind coins too small to pay for themselves and counts them', () => {
    const { wallet, utxos } = fundedOldWallet([5e8, 100, 200]);
    const plan = planCoinMoves({ wallet, utxos, destination: destination(), feeRate: 10 });
    expect(plan.moves[0].coins).toHaveLength(1);
    expect(plan.left).toBe(2);
    expect(plan.leftValue).toBe(300);
  });

  it('refuses to move coins back into the old wallet', () => {
    const { wallet, utxos } = fundedOldWallet([5e8]);
    expect(() => planCoinMoves({ wallet, utxos, destination: wallet._getExternalAddressByIndex(3), feeRate: 10 })).toThrow('new wallet');
  });

  it('refuses a fee that would eat more than the cap', () => {
    // 5 MARS may pay at most 0.05 MARS; about 192 bytes at 30,000 zubrins a byte is more.
    const { wallet, utxos } = fundedOldWallet([5e8]);
    expect(() => planCoinMoves({ wallet, utxos, destination: destination(), feeRate: 30000 })).toThrow('unusually high');
  });

  it('refuses cleanly when the coins cannot pay the fee at all', () => {
    const { wallet, utxos } = fundedOldWallet([2e6]);
    expect(() => planCoinMoves({ wallet, utxos, destination: destination(), feeRate: 10000 })).toThrow('cannot pay the network fee');
  });

  it('asks for a refresh when a coin has no usable value', () => {
    const { wallet, utxos } = fundedOldWallet([5e8]);
    utxos[0].value = 1.5;
    expect(() => planCoinMoves({ wallet, utxos, destination: destination(), feeRate: 10 })).toThrow('Refresh');
  });

  it('keeps the amount above dust', () => {
    expect(DUST_LIMIT).toBe(546);
  });
});

describe('signing and checking a coin move', () => {
  it('signs with the old wallet’s keys and pays exactly the plan to the new wallet', async () => {
    const { wallet, utxos, transactions } = fundedOldWallet([5e8, 3e8]);
    const to = civicAddressOf(walletFrom(NEW_WORDS));
    const { moves } = planCoinMoves({ wallet, utxos, destination: to, feeRate: 10 });
    const built = await buildCoinMove({ wallet, move: moves[0], destination: to, feeRate: 10 });
    const tx = bitcoin.Transaction.fromHex(built.txHex);
    expect(built.txid).toBe(tx.getId());
    expect(tx.outs).toHaveLength(1);
    expect(bitcoin.address.fromOutputScript(tx.outs[0].script, network)).toBe(to);
    expect(tx.outs[0].value).toBe(moves[0].amount);
    // Every input carries a valid signature for the old wallet's key.
    tx.ins.forEach((input, index) => {
      const prevTx = transactions.get(Buffer.from(input.hash).reverse().toString('hex'));
      const { signature, pubkey } = bitcoin.payments.p2pkh({ input: input.script, network });
      const hash = tx.hashForSignature(index, prevTx.outs[input.index].script, bitcoin.Transaction.SIGHASH_ALL);
      expect(bitcoin.ECPair.fromPublicKey(pubkey).verify(hash, bitcoin.script.signature.decode(signature).signature)).toBe(true);
    });
  });

  it('refuses a signed transaction that pays anywhere else or spends other coins', async () => {
    const { wallet, utxos } = fundedOldWallet([5e8]);
    const to = civicAddressOf(walletFrom(NEW_WORDS));
    const { moves } = planCoinMoves({ wallet, utxos, destination: to, feeRate: 10 });
    const built = await buildCoinMove({ wallet, move: moves[0], destination: to, feeRate: 10 });

    const elsewhere = bitcoin.Transaction.fromHex(built.txHex);
    elsewhere.outs[0].script = bitcoin.address.toOutputScript(wallet._getExternalAddressByIndex(1), network);
    expect(() => verifyCoinMove({ txHex: elsewhere.toHex(), move: moves[0], destination: to })).toThrow('did not match');

    const otherCoin = { ...moves[0], coins: [{ ...moves[0].coins[0], vout: 7 }] };
    expect(() => verifyCoinMove({ txHex: built.txHex, move: otherCoin, destination: to })).toThrow('did not match');
    expect(() => verifyCoinMove({ txHex: 'zz', move: moves[0], destination: to })).toThrow('did not match');
  });
});

describe('switching the civic wallet after confirmation', () => {
  it('makes the new wallet civic and marks the old one as moved', () => {
    const oldWallet = walletFrom(OLD_WORDS).setCivic();
    const newWallet = walletFrom(NEW_WORDS);
    switchCivicWallet({ oldWallet, newWallet });
    expect(newWallet.civic).toBe(true);
    expect(newWallet.getLabel()).toBe(CIVIC_LABEL);
    expect(oldWallet.civic).toBe(false);
    expect(oldWallet.getLabel()).toBe(MOVED_LABEL);
  });

  it('refuses to switch a wallet onto itself', () => {
    const wallet = walletFrom(OLD_WORDS);
    expect(() => switchCivicWallet({ oldWallet: wallet, newWallet: walletFrom(OLD_WORDS) })).toThrow('Choose a new wallet');
  });
});

describe('wallet order after a move', () => {
  const w = (name, flags = {}) => ({ name, ...flags });

  it('puts the civic wallet first and the moved wallet last', () => {
    const moved = w('old', { movedFromCivic: true });
    const savings = w('savings');
    const civic = w('new', { civic: true });
    expect(orderAfterMove([moved, savings, civic]).map(x => x.name)).toEqual(['new', 'savings', 'old']);
  });

  it('leaves the list alone when nothing has moved, or the order is already right', () => {
    const list = [w('a'), w('civic', { civic: true }), w('b')];
    expect(orderAfterMove(list)).toBe(list);
    const done = [w('new', { civic: true }), w('b'), w('old', { movedFromCivic: true })];
    expect(orderAfterMove(done)).toBe(done);
  });

  it('switching then ordering leaves the new civic wallet in front', () => {
    const oldWallet = walletFrom(OLD_WORDS).setCivic();
    const newWallet = walletFrom(NEW_WORDS);
    switchCivicWallet({ oldWallet, newWallet });
    expect(orderAfterMove([oldWallet, newWallet])).toEqual([newWallet, oldWallet]);
  });
});
