// Move to a new wallet.
//
// When someone else may know a wallet's recovery words, the only safe course
// is a new wallet with new words: move every coin to it, then move the civic
// identity (the Republic account known by the old wallet's first address).
//
// The coins move at once, by an ordinary signed transaction. The identity
// moves only after the account's owner confirms a link the Republic emails to
// them: whoever holds the old words could ask for the same move, but cannot
// read the owner's mail. Until that confirmation the new wallet must not sign
// in to the Republic, or the Republic would open a second, empty account for
// its address.
//
// Network access is passed in, so everything here can be tested against a
// fake. Keys come from the wallets' own accessors and stay in memory.
import * as bitcoin from 'bitcoinjs-lib';
import { Marscoin } from './constants';
import { signCivicMessage } from './civic-auth';

const NETWORK = Marscoin.mainnet;

export const CIVIC_MOVE_URL = 'https://martianrepublic.org/api/civic/move';
export const DUST_LIMIT = 546; // zubrins; an output at or below this is refused
// About 15 kB per transaction, as for older funds. More coins take more moves.
export const MAX_MOVE_INPUTS = 100;
const FEE_FLOOR_BOUND = 1000000; // 0.01 MARS
// The most one move may pay in fees: 1% of what it moves, or 0.01 MARS.
export const maxMoveFee = total => Math.max(Math.floor(total / 100), FEE_FLOOR_BOUND);

export const MOVED_LABEL = 'MOVED WALLET: DO NOT USE';
export const CIVIC_LABEL = 'CIVIC WALLET';
const OPEN_STATUSES = ['awaiting_email', 'manual_review'];
export const MOVE_STATUSES = [...OPEN_STATUSES, 'confirmed', 'cancelled', 'expired'];

export class WalletMoveError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'WalletMoveError';
    this.code = code;
  }
}
const refuse = (code, message) => new WalletMoveError(code, message);

// The address the Republic knows a wallet by.
export const civicAddressOf = wallet => wallet._getExternalAddressByIndex(0);

const p2pkhScript = address => bitcoin.address.toOutputScript(address, NETWORK);

// ---------------------------------------------------------------- the coins

/**
 * Split the wallet's coins into moves of at most MAX_MOVE_INPUTS coins, each
 * paying everything it spends, less its fee, to the destination. Largest coins
 * go first, so the first move carries most of the value. Coins too small to pay
 * for their own place in a transaction are left behind and counted.
 *
 * @returns {{moves: Array<{coins, total, fee, amount}>, total, left, leftValue}}
 */
export function planCoinMoves({ wallet, utxos, destination, feeRate }) {
  if (!Number.isFinite(feeRate) || feeRate < 1) throw refuse('MOVE_FEE', 'The network fee could not be worked out. Try again.');
  if (!wallet.isAddressValid(destination)) throw refuse('MOVE_DESTINATION', 'The new wallet’s address is not a valid Marscoin address.');
  if (wallet.weOwnAddress(destination) === true)
    throw refuse('MOVE_DESTINATION', 'The coins must move to the new wallet, not to this one.');
  const rate = Math.ceil(feeRate);
  // Roughly what one coin adds to a transaction's fee.
  const inputCost = 148 * rate;
  const usable = [];
  let left = 0;
  let leftValue = 0;
  for (const coin of utxos || []) {
    if (!Number.isSafeInteger(coin.value) || coin.value <= 0) throw refuse('MOVE_REFRESH', 'Refresh the wallet before moving its coins.');
    if (coin.value <= inputCost) {
      left++;
      leftValue += coin.value;
    } else {
      usable.push(coin);
    }
  }
  usable.sort((a, b) => b.value - a.value);
  const moves = [];
  for (let start = 0; start < usable.length; start += MAX_MOVE_INPUTS) {
    const batch = usable.slice(start, start + MAX_MOVE_INPUTS);
    let selection;
    try {
      selection = wallet.coinselect(batch, [{ address: destination }], rate, destination);
    } catch (_) {
      throw refuse('MOVE_FEE', 'These coins cannot pay the network fee right now. Try again later.');
    }
    const { inputs, outputs, fee } = selection;
    const total = inputs.reduce((sum, coin) => sum + coin.value, 0);
    if (inputs.length !== batch.length || outputs.length !== 1 || outputs[0].address !== destination) {
      throw refuse('MOVE_PLAN', 'The move could not be put together. Try again.');
    }
    const amount = outputs[0].value;
    if (!Number.isSafeInteger(amount) || amount <= DUST_LIMIT || total - amount !== fee) {
      throw refuse('MOVE_PLAN', 'The move could not be put together. Try again.');
    }
    if (fee > maxMoveFee(total)) throw refuse('MOVE_FEE', 'The network fee is unusually high right now. Try again later.');
    moves.push({ coins: inputs, total, fee, amount });
  }
  return { moves, total: moves.reduce((sum, move) => sum + move.total, 0), left, leftValue };
}

/**
 * Sign one planned move with the old wallet's keys and check the result from
 * its bytes. It is NOT broadcast here.
 */
export async function buildCoinMove({ wallet, move, destination, feeRate }) {
  const { tx } = await wallet.createTransaction(move.coins, [{ address: destination }], Math.ceil(feeRate), destination);
  return verifyCoinMove({ txHex: tx.toHex(), move, destination });
}

/**
 * Read a signed move back from its bytes: it must spend exactly the planned
 * coins and pay exactly the planned amount to the destination, nothing else.
 */
export function verifyCoinMove({ txHex, move, destination }) {
  const fail = () => refuse('MOVE_CHECK', 'The signed move did not match what was planned. Nothing was sent.');
  let tx;
  try {
    tx = bitcoin.Transaction.fromHex(txHex);
  } catch (_) {
    throw fail();
  }
  const planned = new Set(move.coins.map(coin => `${coin.txId || coin.txid}:${coin.vout}`));
  const spent = new Set(tx.ins.map(input => `${Buffer.from(input.hash).reverse().toString('hex')}:${input.index}`));
  if (tx.ins.length !== planned.size || spent.size !== planned.size || [...planned].some(key => !spent.has(key))) throw fail();
  if (tx.outs.length !== 1 || !tx.outs[0].script.equals(p2pkhScript(destination)) || tx.outs[0].value !== move.amount) throw fail();
  if (move.total - move.amount !== move.fee || move.fee > maxMoveFee(move.total)) throw fail();
  return { txHex, txid: tx.getId(), amount: move.amount, fee: move.fee, inputs: tx.ins.length };
}

// ------------------------------------------------------- the civic identity

// The exact words both wallets sign. The Republic checks the same string.
export const civicMoveMessage = (oldAddress, newAddress, t) => `Martian Republic civic move: ${oldAddress} -> ${newAddress} at ${t}`;

/**
 * The request asking the Republic to move the identity: signed by the old
 * wallet (it is the account) and by the new one (it can sign for its address).
 */
export function buildCivicMoveRequest({ oldWallet, newWallet, now = Date.now() }) {
  const oldAddress = civicAddressOf(oldWallet);
  const newAddress = civicAddressOf(newWallet);
  if (!oldAddress || !newAddress || oldAddress === newAddress) throw refuse('MOVE_DESTINATION', 'Choose a new wallet to move to.');
  const t = Math.floor(now / 1000);
  const message = civicMoveMessage(oldAddress, newAddress, t);
  return {
    old_address: oldAddress,
    new_address: newAddress,
    t,
    sig_old: signCivicMessage(oldWallet, message),
    sig_new: signCivicMessage(newWallet, message),
  };
}

const REF = /^[0-9a-f]{32}$/;

/**
 * Send the request with the old identity's session. Resolves to
 * { status: 'awaiting_email' | 'manual_review', ref, emailHint }.
 */
export async function requestCivicMove({ request, token, post }) {
  let response;
  try {
    response = await post(CIVIC_MOVE_URL, request, { headers: { Authorization: `Bearer ${token}` }, timeout: 20000 });
  } catch (error) {
    const status = error?.response?.status;
    const said = typeof error?.response?.data?.error === 'string' ? error.response.data.error.slice(0, 200) : '';
    if (status === 409) throw refuse('MOVE_TAKEN', said || 'That address already belongs to another account.');
    if (status === 422) throw refuse('MOVE_REFUSED', said || 'The Republic did not accept the request.');
    if (status === 429) throw refuse('MOVE_BUSY', 'Too many requests. Wait an hour, then try again.');
    if (status === 401) throw refuse('MOVE_SESSION', 'Your Republic session has ended. Open the Republic tab once, then try again.');
    throw refuse('MOVE_NETWORK', 'The Republic could not be reached. Check your connection and try again.');
  }
  const data = response?.data || {};
  if (!OPEN_STATUSES.includes(data.status) || !REF.test(data.ref || '')) {
    throw refuse('MOVE_NETWORK', 'The Republic sent an answer this app does not understand.');
  }
  return { status: data.status, ref: data.ref, emailHint: typeof data.email_hint === 'string' ? data.email_hint.slice(0, 80) : '' };
}

/** Where a move stands. Needs no session: the reference is the secret. */
export async function civicMoveStatus({ ref, get, newAddress }) {
  if (!REF.test(ref || '')) throw refuse('MOVE_REF', 'This move is not known.');
  let response;
  try {
    response = await get(`${CIVIC_MOVE_URL}/${ref}`, { timeout: 15000 });
  } catch (error) {
    if (error?.response?.status === 404) throw refuse('MOVE_REF', 'This move is not known.');
    throw refuse('MOVE_NETWORK', 'The Republic could not be reached. Check your connection and try again.');
  }
  const data = response?.data || {};
  if (!MOVE_STATUSES.includes(data.status)) throw refuse('MOVE_NETWORK', 'The Republic sent an answer this app does not understand.');
  if (newAddress && data.new_address && data.new_address !== newAddress) {
    throw refuse('MOVE_MISMATCH', 'The Republic reports a different new address. Do not continue: contact the Marscoin Foundation.');
  }
  return data.status;
}

/**
 * The wallet list once an identity has moved: the civic wallet first and every
 * wallet marked as moved last, so the phone never opens on a wallet that must
 * not be used. The same array comes back when nothing has moved or the order
 * is already right.
 */
export function orderAfterMove(wallets) {
  const list = Array.isArray(wallets) ? wallets : [];
  if (!list.some(wallet => wallet?.movedFromCivic)) return wallets;
  const civic = list.filter(wallet => wallet?.civic && !wallet?.movedFromCivic);
  const moved = list.filter(wallet => wallet?.movedFromCivic);
  const rest = list.filter(wallet => !civic.includes(wallet) && !moved.includes(wallet));
  const ordered = [...civic, ...rest, ...moved];
  return ordered.every((wallet, i) => wallet === list[i]) ? wallets : ordered;
}

/**
 * After the Republic confirms: the new wallet becomes the civic wallet and the
 * old one is marked so it is not used again. The caller saves to disk; the app
 * then signs in with the new wallet, which the Republic now knows.
 */
export function switchCivicWallet({ oldWallet, newWallet }) {
  if (civicAddressOf(oldWallet) === civicAddressOf(newWallet)) throw refuse('MOVE_DESTINATION', 'Choose a new wallet to move to.');
  oldWallet.civic = false;
  // Remembered so the move can still be recorded on-chain from this wallet.
  oldWallet.movedFromCivic = true;
  oldWallet.setLabel(MOVED_LABEL);
  newWallet.setCivic();
  newWallet.setLabel(CIVIC_LABEL);
}
