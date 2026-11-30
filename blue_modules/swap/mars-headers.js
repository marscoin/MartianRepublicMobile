// Proof-of-work verification for Marscoin block headers.
//
// Marscoin is merge-mined: a block is usually secured not by hashing its own
// header but by a parent-chain block (scrypt) whose coinbase commits to the
// Marscoin block hash. Checking that work on the phone means a server cannot
// simply invent the block that contains a swap's Marscoin lock; it would have
// to mine it.
//
// This is not a full light client. Difficulty adjustment is not re-derived;
// instead the blocks confirming a swap must together carry work in line with
// what the real chain does (see MIN_WORK_PER_CONFIRMATION), every single block
// must carry at least a little, and the server must be on the chain through a
// block hard-coded below.
import * as bitcoin from 'bitcoinjs-lib';

const scrypt = require('scryptsy');

const AUXPOW_FLAG = 0x100;
export const MARS_CHAIN_ID = 0x029c;
const MERGED_MINING_MAGIC = Buffer.from('fabe6d6d', 'hex');

// A block of the real chain, checked on 2026-11-30 against explore.marscoin.org
// (/api/block-index), electrum.marscoin.org and electrum2.marscoin.org, which all
// agreed. A server whose chain has another block at this height is not on the
// Marscoin chain, and no swap lock can sit at or below it. Move it forward now
// and then; a release more than a few months old still works.
export const MARS_CHECKPOINT = {
  height: 3612000,
  hash: '83de429cf6cb66b952b46105c257cb10a99fd2d9ab4d4ccb2648d757ddeca07d',
};

// Difficulty on the real chain, read from every block between 3,590,000 and
// 3,612,858 (2026-10-29 to 2026-11-30): median 97,000, a quarter of blocks below
// 59,600, one in ten below 38,000, 174 below 8,000, and the lowest 4,970.
// Mining on Marscoin comes and goes, so single blocks far below the median are
// normal; the old floor of 8,000 refused real chains now and then.
//
// No block may claim less than this. Kept below the lowest real block, so a
// genuine chain is not refused; on its own it is not what makes forging
// expensive.
export const MIN_DIFFICULTY = 4000;
// What does: the blocks from the one holding a swap's lock up to the tip must
// together carry at least this much difficulty for every confirmation the swap
// requires. That is the work of the real chain at a quiet time, so a forger has
// to out-mine the real network for as many blocks as the swap waits for. When
// real difficulty is low, the swap simply waits for more blocks.
export const MIN_WORK_PER_CONFIRMATION = 40000;
// Target of difficulty 1 (compact 0x1d00ffff), the scale nodes report difficulty on.
const DIFFICULTY_ONE = BigInt('0x00000000ffff0000000000000000000000000000000000000000000000000000');

const reversedHex = buffer => Buffer.from(buffer).reverse().toString('hex');
const big = buffer => BigInt(`0x${reversedHex(buffer) || '0'}`);

export function bitsToTarget(bits) {
  // eslint-disable-next-line no-bitwise
  const exponent = bits >>> 24;
  // eslint-disable-next-line no-bitwise
  const mantissa = BigInt(bits & 0x007fffff);
  // eslint-disable-next-line no-bitwise
  if (bits & 0x00800000 || mantissa === 0n) throw new Error('Invalid block header.');
  return exponent <= 3 ? mantissa >> BigInt(8 * (3 - exponent)) : mantissa << BigInt(8 * (exponent - 3));
}

export const targetDifficulty = target => Number((DIFFICULTY_ONE * 1000n) / target) / 1000;

const scryptHash = header80 => scrypt(header80, header80, 1024, 1, 1, 32);

function merkleUp(leaf, branch, index) {
  let node = leaf;
  let position = index;
  for (const sibling of branch) {
    // eslint-disable-next-line no-bitwise
    node = bitcoin.crypto.hash256(position & 1 ? Buffer.concat([sibling, node]) : Buffer.concat([node, sibling]));
    // eslint-disable-next-line no-bitwise
    position >>= 1;
  }
  return node;
}

function readVarInt(buffer, offset) {
  const first = buffer[offset];
  if (first < 0xfd) return { value: first, offset: offset + 1 };
  if (first === 0xfd) return { value: buffer.readUInt16LE(offset + 1), offset: offset + 3 };
  throw new Error('Invalid block header.');
}

function readBranch(buffer, start) {
  let { value: count, offset } = readVarInt(buffer, start);
  if (count > 32) throw new Error('Invalid block header.');
  const hashes = [];
  for (let i = 0; i < count; i++) {
    hashes.push(buffer.slice(offset, offset + 32));
    offset += 32;
  }
  const index = buffer.readInt32LE(offset);
  return { hashes, index, offset: offset + 4 };
}

// Splits a serialised header into its fixed part and, for merge-mined blocks,
// the proof that a parent-chain block committed to it.
export function parseHeader(hex) {
  const raw = Buffer.from(hex, 'hex');
  if (raw.length < 80) throw new Error('Invalid block header.');
  const base = raw.slice(0, 80);
  const version = base.readInt32LE(0);
  const header = {
    base,
    version,
    hash: bitcoin.crypto.hash256(base),
    previous: base.slice(4, 36),
    merkleRoot: reversedHex(base.slice(36, 68)),
    time: base.readUInt32LE(68),
    bits: base.readUInt32LE(72),
    auxpow: null,
  };
  // eslint-disable-next-line no-bitwise
  if (!(version & AUXPOW_FLAG)) {
    if (raw.length !== 80) throw new Error('Invalid block header.');
    return header;
  }
  // eslint-disable-next-line no-bitwise
  if (version >>> 16 !== MARS_CHAIN_ID) throw new Error('This block header is for another chain.');
  const coinbase = bitcoin.Transaction.fromBuffer(raw.slice(80), true);
  let offset = 80 + coinbase.byteLength();
  offset += 32; // parent block hash, unused (derived from the parent header below)
  const coinbaseBranch = readBranch(raw, offset);
  const chainBranch = readBranch(raw, coinbaseBranch.offset);
  const parent = raw.slice(chainBranch.offset, chainBranch.offset + 80);
  if (parent.length !== 80 || chainBranch.offset + 80 !== raw.length) throw new Error('Invalid block header.');
  header.auxpow = { coinbase, coinbaseBranch, chainBranch, parent };
  return header;
}

// The slot a chain must occupy in a merged-mining tree, so that one unit of
// parent work cannot be counted for the same chain twice.
function expectedChainIndex(nonce, chainId, height) {
  // eslint-disable-next-line no-bitwise
  let rand = (BigInt(nonce) * 1103515245n + 12345n) & 0xffffffffn;
  rand += BigInt(chainId);
  // eslint-disable-next-line no-bitwise
  rand = (rand * 1103515245n + 12345n) & 0xffffffffn;
  // eslint-disable-next-line no-bitwise
  return Number(rand % (1n << BigInt(height)));
}

// Throws unless the header carries valid proof of work at or above the floor.
export function assertHeaderWork(header, minDifficulty = MIN_DIFFICULTY) {
  const target = bitsToTarget(header.bits);
  if (targetDifficulty(target) < minDifficulty) throw new Error('The block claims too little proof of work.');
  if (!header.auxpow) {
    if (big(scryptHash(header.base)) > target) throw new Error('The block lacks proof of work.');
    return;
  }
  const { coinbase, coinbaseBranch, chainBranch, parent } = header.auxpow;
  // The parent block must not itself be a block of this chain.
  // eslint-disable-next-line no-bitwise
  if (parent.readInt32LE(0) >>> 16 === MARS_CHAIN_ID) throw new Error('The block lacks proof of work.');
  // 1. The parent block's coinbase is in the parent block, as its first transaction.
  if (coinbaseBranch.index !== 0) throw new Error('The block lacks proof of work.');
  if (!merkleUp(coinbase.getHash(), coinbaseBranch.hashes, 0).equals(parent.slice(36, 68)))
    throw new Error('The block lacks proof of work.');
  // 2. That coinbase commits to this block: the merged-mining marker followed
  //    by the root of a tree containing our block hash at the required slot.
  const chainRoot = Buffer.from(merkleUp(header.hash, chainBranch.hashes, chainBranch.index)).reverse();
  const script = coinbase.ins[0].script;
  const marker = script.indexOf(MERGED_MINING_MAGIC);
  if (marker < 0 || script.indexOf(MERGED_MINING_MAGIC, marker + 4) >= 0) throw new Error('The block lacks proof of work.');
  const commitment = script.slice(marker + 4);
  if (commitment.length < 40 || !commitment.slice(0, 32).equals(chainRoot)) throw new Error('The block lacks proof of work.');
  const size = commitment.readUInt32LE(32);
  const nonce = commitment.readUInt32LE(36);
  const height = chainBranch.hashes.length;
  // eslint-disable-next-line no-bitwise
  if (size !== 1 << height || chainBranch.index !== expectedChainIndex(nonce, MARS_CHAIN_ID, height)) {
    throw new Error('The block lacks proof of work.');
  }
  // 3. The parent block's own hash meets this block's target.
  if (big(scryptHash(parent)) > target) throw new Error('The block lacks proof of work.');
}

// The block hash as explorers show it. Only the first 80 bytes are hashed, so
// this is cheap and does not check any work.
export const headerId = hex => {
  const raw = Buffer.from(hex, 'hex');
  if (raw.length < 80) throw new Error('Invalid block header.');
  return reversedHex(bitcoin.crypto.hash256(raw.slice(0, 80)));
};

// Verifies consecutive headers: each has valid work and builds on the one
// before. Returns the parsed headers, each with its block hash (`id`) and the
// difficulty it was mined at.
export function verifyHeaderChain(headersHex, minDifficulty = MIN_DIFFICULTY) {
  const headers = headersHex.map(parseHeader);
  headers.forEach((header, index) => {
    assertHeaderWork(header, minDifficulty);
    if (index > 0 && !header.previous.equals(headers[index - 1].hash)) throw new Error('The blocks do not form a chain.');
    header.id = reversedHex(header.hash);
    header.difficulty = targetDifficulty(bitsToTarget(header.bits));
  });
  return headers;
}

// Total difficulty of a run of verified headers.
export const chainWork = headers => headers.reduce((sum, header) => sum + header.difficulty, 0);
