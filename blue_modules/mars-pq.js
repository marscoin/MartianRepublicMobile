/**
 * Marscoin Post-Quantum (v29.0 Stage 1) primitives for MarsWallet.
 *
 * Implements:
 *   - Locked Stage 1 mainnet buried activation height (3,642,000 + 6-block reorg margin)
 *   - PQ HD v1 hash-only derivation (doc/quantum-pq-key-derivation-v1.md):
 *     HMAC-SHA512 root ("Marscoin PQ seed"), hardened-only children,
 *     HKDF-Expand-SHA512 ("Marscoin P2WPQH keygen" || param_set),
 *     SLIP-44 coin type 107' (mainnet) / 1' (testnets/marsqnet), mpqprv1 / mpqid1 Bech32m
 *   - P2WPQH witness v2 (OP_2 <32B>) Bech32m addresses (mars1z... / mqt1z...)
 *   - Unified Marscoin address <-> scriptPubKey codec (Base58 + Bech32 v0 + Bech32m v2)
 *   - SignatureHashPQ (doc/quantum-p2wpqh-sighash-v1.md) & 3-item witness framing
 *   - Emergency Rescue MRC v1 (103-byte anti-squatting OP_RETURN) commitment helper
 */

const crypto = require('crypto');
const bitcoin = require('bitcoinjs-lib');
const { bech32, bech32m } = require('bech32');
const slhdsa = require('./mars-pq-slhdsa');

const DEFAULT_MARS_NETWORK = {
  messagePrefix: '\x19Marscoin Signed Message:\n',
  bech32: 'mars',
  bip44: 2,
  bip32: { public: 0x043587cf, private: 0x04358394 },
  pubKeyHash: 0x32,
  scriptHash: 0x32,
  wif: 0x80,
};

// Locked Stage 1 activation heights (src/kernel/chainparams.cpp, Marscoin Core v29.0.0)
const MAINNET_PQ_ACTIVATION_HEIGHT = 3642000;
const MAINNET_RESCUE_ACTIVATION_HEIGHT = 3642000;
const MAINNET_PQ_REORG_MARGIN = 6; // require 6 blocks past H_pq before wallet emits mars1z...

const HARDENED = 0x80000000;
const PQ_COIN_TYPE_MAINNET = 107;
const PQ_COIN_TYPE_TESTNET = 1;

const ROOT_HMAC_KEY = Buffer.from('Marscoin PQ seed', 'ascii');
const KEYGEN_INFO = Buffer.from('Marscoin P2WPQH keygen', 'ascii');
const NODE_HRP = 'mpqprv';
const NODE_ID_TAG = Buffer.from('Marscoin/PQHD/node-id', 'ascii');
const NODE_ID_HRP = 'mpqid';

const P2WPQH_WITNESS_VERSION = 2;
const P2WPQH_PROGRAM_SIZE = 32;
const PARAM_SET_SLH_DSA_SHA2_128S = slhdsa.PARAM_SET_SLH_DSA_SHA2_128S;
const P2WPQH_SIGHASH_TAG = Buffer.from('Marscoin/P2WPQH/sighash', 'ascii');

const PQ_SIGHASH_DEFAULT = 0x00;
const PQ_SIGHASH_ALL = 0x01;
const PQ_SIGHASH_NONE = 0x02;
const PQ_SIGHASH_SINGLE = 0x03;
const PQ_SIGHASH_ANYONECANPAY = 0x80;

// Weight & dust budgets (doc/quantum-p2wpqh-sighash-v1.md)
const P2WPQH_SIG_PAYLOAD_DEFAULT_LEN = 1 + slhdsa.SIG_SIZE; // 7857 bytes
const P2WPQH_SIG_PAYLOAD_EXPLICIT_LEN = 2 + slhdsa.SIG_SIZE; // 7858 bytes
const P2WPQH_WITNESS_SIZE_EST = 7897; // worst-case serialized witness bytes
const P2WPQH_INPUT_WEIGHT_EST = 41 * 4 + P2WPQH_WITNESS_SIZE_EST; // 8061 WU (~2016 vB)
const P2WPQH_INPUT_VBYTES_EST = Math.ceil(P2WPQH_INPUT_WEIGHT_EST / 4); // 2016 vB
const P2WPQH_OUTPUT_SIZE = 43; // 8B value + 1B len + 34B OP_2 <32B>
const MAX_STANDARD_TX_WEIGHT = 400000;

// Emergency Rescue MRC v1 constants (100B payload / 103B scriptPubKey)
const RESCUE_COMMIT_MAGIC = Buffer.from([0x4d, 0x52, 0x43, 0x01]); // "MRC\x01"
const RESCUE_COMMIT_BURN = 1000000; // 0.01 MARS
const MAX_RESCUE_COMMIT_BURN = 1000000000; // 10 MARS safety cap
const RESCUE_SECRET_KEY = 0x01;
const RESCUE_SECRET_BIP32_NODE = 0x02;
const RESCUE_SECRET_BIP32_SEED = 0x03;
const RESCUE_AID_TAG = Buffer.from('Marscoin/Rescue/aid', 'ascii');
const RESCUE_SDP_TAG = Buffer.from('Marscoin/Rescue/sdp', 'ascii');

// ---------------------------------------------------------------------------
// Hashing & serialization helpers
// ---------------------------------------------------------------------------

function sha256(data) {
  return crypto.createHash('sha256').update(data).digest();
}

function hmacSha512(key, data) {
  return crypto.createHmac('sha512', key).update(data).digest();
}

function taggedHash(tag, msg) {
  const tagHash = sha256(tag);
  return sha256(Buffer.concat([tagHash, tagHash, msg]));
}

function encodeCompactSize(n) {
  if (n < 0xfd) return Buffer.from([n]);
  if (n <= 0xffff) {
    const b = Buffer.alloc(3);
    b[0] = 0xfd;
    b.writeUInt16LE(n, 1);
    return b;
  }
  if (n <= 0xffffffff) {
    const b = Buffer.alloc(5);
    b[0] = 0xfe;
    b.writeUInt32LE(n, 1);
    return b;
  }
  throw new Error('CompactSize > 32-bit unsupported');
}

function writeInt64LE(value) {
  const b = Buffer.alloc(8);
  const bi = BigInt(value);
  b.writeUInt32LE(Number(bi & 0xffffffffn), 0);
  b.writeUInt32LE(Number((bi >> 32n) & 0xffffffffn), 4);
  return b;
}

function writeUInt32LE(v) {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(v >>> 0, 0);
  return b;
}

function writeInt32LE(v) {
  const b = Buffer.alloc(4);
  b.writeInt32LE(v | 0, 0);
  return b;
}

function writeUInt32BE(v) {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(v >>> 0, 0);
  return b;
}

function serializeScript(script) {
  const buf = Buffer.from(script);
  return Buffer.concat([encodeCompactSize(buf.length), buf]);
}

function serializeTxOut(value, script) {
  return Buffer.concat([writeInt64LE(value), serializeScript(script)]);
}

// ---------------------------------------------------------------------------
// Activation height gates
// ---------------------------------------------------------------------------

function isPQConsensusActive(height, activationHeight = MAINNET_PQ_ACTIVATION_HEIGHT) {
  return Number.isInteger(height) && activationHeight > 0 && height >= activationHeight;
}

function isPQWalletSafe(
  tipHeight,
  { activationHeight = MAINNET_PQ_ACTIVATION_HEIGHT, reorgMargin = MAINNET_PQ_REORG_MARGIN } = {},
) {
  if (!Number.isInteger(tipHeight) || tipHeight < 0 || activationHeight <= 0) return false;
  return tipHeight + 1 >= activationHeight + Math.max(0, reorgMargin);
}

function p2wpqhEconomicDustSats(relayFeeSatPerKb = 100000) {
  // BIP-141/Core economic dust floor: (output 43B + spend ~2016 vB) * relayFee / 1000
  const spendVBytes = P2WPQH_OUTPUT_SIZE + P2WPQH_INPUT_VBYTES_EST;
  return Math.max(546, Math.ceil((spendVBytes * Math.max(1000, relayFeeSatPerKb)) / 1000));
}

// ---------------------------------------------------------------------------
// P2WPQH (witness v2) & Unified Marscoin Address Codec (Base58 + Bech32 + Bech32m)
// ---------------------------------------------------------------------------

function p2wpqhProgram(pubkey, paramSetId = PARAM_SET_SLH_DSA_SHA2_128S) {
  const pk = Buffer.from(pubkey);
  if (paramSetId !== PARAM_SET_SLH_DSA_SHA2_128S) {
    throw new Error(`Unsupported PQ parameter set id: 0x${Number(paramSetId).toString(16)}`);
  }
  if (pk.length !== slhdsa.PK_SIZE) {
    throw new Error(`SLH-DSA-SHA2-128s public key must be ${slhdsa.PK_SIZE} bytes`);
  }
  return sha256(Buffer.concat([Buffer.from([paramSetId]), pk]));
}

function p2wpqhScriptFromProgram(program) {
  const prog = Buffer.from(program);
  if (prog.length !== P2WPQH_PROGRAM_SIZE) {
    throw new Error(`P2WPQH witness program must be ${P2WPQH_PROGRAM_SIZE} bytes`);
  }
  return Buffer.concat([Buffer.from([0x52, 0x20]), prog]);
}

function p2wpqhScript(pubkey, paramSetId = PARAM_SET_SLH_DSA_SHA2_128S) {
  return p2wpqhScriptFromProgram(p2wpqhProgram(pubkey, paramSetId));
}

function isP2WPQHScript(script) {
  if (!script) return false;
  const buf = Buffer.isBuffer(script) ? script : Buffer.from(script);
  return buf.length === 34 && buf[0] === 0x52 && buf[1] === 0x20;
}

function encodeP2WPQH(program, hrp = 'mars') {
  const prog = Buffer.from(program);
  if (prog.length !== P2WPQH_PROGRAM_SIZE) {
    throw new Error(`P2WPQH witness program must be ${P2WPQH_PROGRAM_SIZE} bytes`);
  }
  const words = [P2WPQH_WITNESS_VERSION, ...bech32m.toWords(prog)];
  return bech32m.encode(hrp, words);
}

function pubkeyToP2WPQH(pubkey, { hrp = 'mars', paramSetId = PARAM_SET_SLH_DSA_SHA2_128S } = {}) {
  return encodeP2WPQH(p2wpqhProgram(pubkey, paramSetId), hrp);
}

function decodeP2WPQH(address, expectedHrp = 'mars') {
  if (typeof address !== 'string' || !address) return null;
  let dec;
  try {
    dec = bech32m.decode(address);
  } catch (_) {
    return null;
  }
  if (expectedHrp && dec.prefix !== expectedHrp) return null;
  if (!dec.words.length || dec.words[0] !== P2WPQH_WITNESS_VERSION) return null;
  let prog;
  try {
    prog = Buffer.from(bech32m.fromWords(dec.words.slice(1)));
  } catch (_) {
    return null;
  }
  if (prog.length !== P2WPQH_PROGRAM_SIZE) return null;
  return prog;
}

function isP2WPQHAddress(address, expectedHrp = 'mars') {
  return decodeP2WPQH(address, expectedHrp) !== null;
}

/**
 * Convert ANY valid Marscoin address (Base58 P2PKH/P2SH, Bech32 v0, or
 * Bech32m v2 P2WPQH mars1z...) into its consensus scriptPubKey Buffer.
 */
function marsAddressToOutputScript(address, network = DEFAULT_MARS_NETWORK) {
  if (typeof address !== 'string' || !address) {
    throw new Error('Invalid Marscoin address');
  }
  const hrp = (network && network.bech32) || 'mars';
  if (address.toLowerCase().startsWith(`${hrp}1`)) {
    // Try Bech32m witness v1..16 first (including P2WPQH witness v2)
    try {
      const decM = bech32m.decode(address);
      if (decM.prefix === hrp && decM.words.length > 0 && decM.words[0] >= 1 && decM.words[0] <= 16) {
        const witver = decM.words[0];
        const prog = Buffer.from(bech32m.fromWords(decM.words.slice(1)));
        if (witver === P2WPQH_WITNESS_VERSION) {
          if (prog.length !== P2WPQH_PROGRAM_SIZE) {
            throw new Error('P2WPQH witness v2 program must be 32 bytes');
          }
          return p2wpqhScriptFromProgram(prog);
        }
        if (prog.length >= 2 && prog.length <= 40) {
          return Buffer.concat([Buffer.from([0x50 + witver, prog.length]), prog]);
        }
      }
    } catch (e) {
      if (e.message && e.message.includes('P2WPQH')) throw e;
    }
    // Try Bech32 witness v0 (P2WPKH / P2WSH)
    const dec0 = bech32.decode(address);
    if (dec0.prefix !== hrp || !dec0.words.length || dec0.words[0] !== 0) {
      throw new Error(`Invalid segwit address: ${address}`);
    }
    const prog0 = Buffer.from(bech32.fromWords(dec0.words.slice(1)));
    if (prog0.length !== 20 && prog0.length !== 32) {
      throw new Error(`Invalid witness v0 program length: ${prog0.length}`);
    }
    return Buffer.concat([Buffer.from([0x00, prog0.length]), prog0]);
  }
  return bitcoin.address.toOutputScript(address, network);
}

/**
 * Convert a Marscoin scriptPubKey Buffer (including OP_2 <32B> P2WPQH) back to its address string.
 */
function marsOutputScriptToAddress(script, network = DEFAULT_MARS_NETWORK) {
  const buf = Buffer.from(script);
  const hrp = (network && network.bech32) || 'mars';
  if (isP2WPQHScript(buf)) {
    return encodeP2WPQH(buf.subarray(2, 34), hrp);
  }
  return bitcoin.address.fromOutputScript(buf, network);
}

/**
 * Compute the ElectrumX protocol scripthash (reversed SHA256(scriptPubKey) hex) for any Marscoin address.
 */
function marsAddressToScripthash(address, network = DEFAULT_MARS_NETWORK) {
  const script = marsAddressToOutputScript(address, network);
  return Buffer.from(sha256(script)).reverse().toString('hex');
}

// ---------------------------------------------------------------------------
// PQ HD v1 (doc/quantum-pq-key-derivation-v1.md)
// ---------------------------------------------------------------------------

function parsePQPath(pathStr) {
  if (typeof pathStr !== 'string' || !pathStr) {
    throw new Error('Invalid PQ HD derivation path');
  }
  let parts = pathStr.trim().split('/');
  if (parts[0] === 'm' || parts[0] === 'M') {
    parts = parts.slice(1);
  }
  return parts.map(part => {
    if (!part || (!part.endsWith('h') && !part.endsWith("'"))) {
      throw new Error(`PQ HD v1 requires hardened-only derivation steps: ${part}`);
    }
    const n = Number(part.slice(0, -1));
    if (!Number.isInteger(n) || n < 0 || n >= HARDENED) {
      throw new Error(`Invalid hardened index: ${part}`);
    }
    return (n | HARDENED) >>> 0;
  });
}

function pqKeyPath(coinType, account, isChange, index) {
  return `m/${coinType}h/${account}h/${isChange ? 1 : 0}h/${index}h`;
}

class PQHDNode {
  constructor(key, chaincode) {
    const k = Buffer.from(key);
    const c = Buffer.from(chaincode);
    if (k.length !== 32 || c.length !== 32) {
      throw new Error('PQHDNode requires 32-byte key and 32-byte chaincode');
    }
    this.key = k;
    this.chaincode = c;
  }

  static fromSeed(seed) {
    const buf = Buffer.from(seed);
    if (buf.length < 16 || buf.length > 64) {
      throw new Error('PQ HD seed must be 16..64 bytes');
    }
    const digest = hmacSha512(ROOT_HMAC_KEY, buf);
    return new PQHDNode(digest.subarray(0, 32), digest.subarray(32, 64));
  }

  deriveChild(index) {
    const idx = index >>> 0;
    if ((idx & HARDENED) === 0) {
      throw new Error('PQ HD v1 forbids unhardened derivation (index must have 0x80000000 set)');
    }
    const data = Buffer.concat([Buffer.from([0x00]), this.key, writeUInt32BE(idx)]);
    const digest = hmacSha512(this.chaincode, data);
    return new PQHDNode(digest.subarray(0, 32), digest.subarray(32, 64));
  }

  derivePath(pathOrIndices) {
    const indices = typeof pathOrIndices === 'string' ? parsePQPath(pathOrIndices) : pathOrIndices;
    let node = this;
    for (const idx of indices) {
      node = node.deriveChild(idx);
    }
    return node;
  }

  encode() {
    // mpqprv1... Bech32m encoding of 64-byte key || chaincode
    const payload = Buffer.concat([this.key, this.chaincode]);
    return bech32m.encode(NODE_HRP, bech32m.toWords(payload), 160);
  }

  static decode(encoded) {
    const dec = bech32m.decode(encoded, 160);
    if (dec.prefix !== NODE_HRP) {
      throw new Error(`Invalid PQHDNode HRP: ${dec.prefix}`);
    }
    const raw = Buffer.from(bech32m.fromWords(dec.words));
    if (raw.length !== 64) {
      throw new Error('Invalid PQHDNode payload');
    }
    return new PQHDNode(raw.subarray(0, 32), raw.subarray(32, 64));
  }

  nodeId() {
    // TaggedHash("Marscoin/PQHD/node-id", key || chaincode) -> 32B
    return taggedHash(NODE_ID_TAG, Buffer.concat([this.key, this.chaincode]));
  }

  encodeNodeId() {
    return bech32m.encode(NODE_ID_HRP, bech32m.toWords(this.nodeId()), 120);
  }

  keygenSeeds(paramSetId = PARAM_SET_SLH_DSA_SHA2_128S) {
    if (paramSetId !== PARAM_SET_SLH_DSA_SHA2_128S) {
      throw new Error(`Unsupported PQ parameter set id: 0x${Number(paramSetId).toString(16)}`);
    }
    // HKDF-Expand-SHA512(PRK = key || chaincode, info = "Marscoin P2WPQH keygen" || param_set_id, L = 48)
    const prk = Buffer.concat([this.key, this.chaincode]);
    const info = Buffer.concat([KEYGEN_INFO, Buffer.from([paramSetId, 0x01])]);
    const okm = hmacSha512(prk, info).subarray(0, 48);
    return {
      skSeed: okm.subarray(0, 16),
      skPrf: okm.subarray(16, 32),
      pkSeed: okm.subarray(32, 48),
    };
  }

  deriveKeypair(paramSetId = PARAM_SET_SLH_DSA_SHA2_128S, hrp = 'mars') {
    const { skSeed, skPrf, pkSeed } = this.keygenSeeds(paramSetId);
    const { pk, sk } = slhdsa.keygenFromSeeds(skSeed, skPrf, pkSeed);
    const program = p2wpqhProgram(pk, paramSetId);
    const address = encodeP2WPQH(program, hrp);
    return { pk, sk, program, address };
  }
}

function decodePQNodeId(encoded) {
  const dec = bech32m.decode(encoded, 120);
  if (dec.prefix !== NODE_ID_HRP) {
    throw new Error(`Invalid PQ node id HRP: ${dec.prefix}`);
  }
  const raw = Buffer.from(bech32m.fromWords(dec.words));
  if (raw.length !== 32) {
    throw new Error('Invalid PQ node id length');
  }
  return raw;
}

// ---------------------------------------------------------------------------
// SignatureHashPQ (doc/quantum-p2wpqh-sighash-v1.md) & Witness Signing
// ---------------------------------------------------------------------------

function isValidPQSighashType(hashType) {
  return (
    hashType === 0x00 ||
    hashType === 0x01 ||
    hashType === 0x02 ||
    hashType === 0x03 ||
    hashType === 0x81 ||
    hashType === 0x82 ||
    hashType === 0x83
  );
}

/**
 * Compute Marscoin SignatureHashPQ for `tx` (bitcoinjs-lib Transaction) at `inIndex`.
 *
 * `spentOutputs` must have length `tx.ins.length`, each `{ value: number, script: Buffer }`.
 */
function signatureHashPQ(
  tx,
  inIndex,
  spentOutputs,
  pubkey,
  { paramSetId = PARAM_SET_SLH_DSA_SHA2_128S, hashType = PQ_SIGHASH_DEFAULT } = {},
) {
  if (!isValidPQSighashType(hashType)) {
    throw new Error(`Invalid P2WPQH sighash type: 0x${Number(hashType).toString(16)}`);
  }
  if (!Number.isInteger(inIndex) || inIndex < 0 || inIndex >= tx.ins.length) {
    throw new Error(`Input index out of range: ${inIndex}`);
  }
  if (!Array.isArray(spentOutputs) || spentOutputs.length !== tx.ins.length) {
    throw new Error('spentOutputs must match tx.ins.length');
  }
  if (paramSetId !== PARAM_SET_SLH_DSA_SHA2_128S) {
    throw new Error(`Unsupported PQ parameter set id: 0x${Number(paramSetId).toString(16)}`);
  }
  const pk = Buffer.from(pubkey);
  if (pk.length !== slhdsa.PK_SIZE) {
    throw new Error(`SLH-DSA pubkey must be ${slhdsa.PK_SIZE} bytes`);
  }

  const outputType = hashType === PQ_SIGHASH_DEFAULT ? PQ_SIGHASH_ALL : hashType & 0x03;
  const inputType = hashType & PQ_SIGHASH_ANYONECANPAY;

  if (outputType === PQ_SIGHASH_SINGLE && inIndex >= tx.outs.length) {
    throw new Error('SIGHASH_SINGLE input index out of output range');
  }

  const parts = [
    Buffer.from([0x00]), // epoch 0
    Buffer.from([hashType]),
    writeInt32LE(tx.version),
    writeUInt32LE(tx.locktime),
  ];

  if (inputType !== PQ_SIGHASH_ANYONECANPAY) {
    const prevoutsBuf = Buffer.concat(
      tx.ins.map(inp => Buffer.concat([Buffer.from(inp.hash), writeUInt32LE(inp.index)])),
    );
    const amountsBuf = Buffer.concat(spentOutputs.map(so => writeInt64LE(so.value)));
    const spksBuf = Buffer.concat(spentOutputs.map(so => serializeScript(so.script)));
    const seqsBuf = Buffer.concat(tx.ins.map(inp => writeUInt32LE(inp.sequence)));
    parts.push(sha256(prevoutsBuf), sha256(amountsBuf), sha256(spksBuf), sha256(seqsBuf));
  }

  if (outputType === PQ_SIGHASH_ALL) {
    const outsBuf = Buffer.concat(tx.outs.map(o => serializeTxOut(o.value, o.script)));
    parts.push(sha256(outsBuf));
  }

  // spend_type = 0x00 (key-path P2WPQH, no annex)
  parts.push(Buffer.from([0x00]));

  if (inputType === PQ_SIGHASH_ANYONECANPAY) {
    const inp = tx.ins[inIndex];
    const so = spentOutputs[inIndex];
    parts.push(
      Buffer.from(inp.hash),
      writeUInt32LE(inp.index),
      writeInt64LE(so.value),
      serializeScript(so.script),
      writeUInt32LE(inp.sequence),
    );
  } else {
    parts.push(writeUInt32LE(inIndex));
  }

  if (outputType === PQ_SIGHASH_SINGLE) {
    const o = tx.outs[inIndex];
    parts.push(sha256(serializeTxOut(o.value, o.script)));
  }

  // Domain bind param_set_id (1B) || pubkey (32B)
  parts.push(Buffer.from([paramSetId]), pk);

  return taggedHash(P2WPQH_SIGHASH_TAG, Buffer.concat(parts));
}

function buildP2WPQHWitness(sigPayload, pubkey, { paramSetId = PARAM_SET_SLH_DSA_SHA2_128S, hashType = PQ_SIGHASH_DEFAULT } = {}) {
  const sig =
    hashType === PQ_SIGHASH_DEFAULT
      ? Buffer.from(sigPayload)
      : Buffer.concat([Buffer.from(sigPayload), Buffer.from([hashType])]);
  return [sig, Buffer.from([paramSetId]), Buffer.from(pubkey)];
}

/**
 * Sign a single P2WPQH input on a bitcoinjs-lib Transaction in place and set its 3-item witness stack.
 */
function signP2WPQHInput(
  tx,
  inIndex,
  spentOutputs,
  { pk, sk, paramSetId = PARAM_SET_SLH_DSA_SHA2_128S, hashType = PQ_SIGHASH_DEFAULT, addrnd = null },
) {
  const digest = signatureHashPQ(tx, inIndex, spentOutputs, pk, { paramSetId, hashType });
  const sigPayload = slhdsa.signMessage(sk, digest, { paramSetId, addrnd });
  tx.setWitness(inIndex, buildP2WPQHWitness(sigPayload, pk, { paramSetId, hashType }));
  return { digest, sigPayload };
}

// ---------------------------------------------------------------------------
// Emergency Rescue MRC v1 (103-byte anti-squatting commitment)
// ---------------------------------------------------------------------------

function computeRescueAid(secretType, secretBytes) {
  return taggedHash(RESCUE_AID_TAG, Buffer.concat([Buffer.from([secretType]), Buffer.from(secretBytes)]));
}

function computeRescueSdp(secretType, secretBytes, revealRoot) {
  const root = Buffer.from(revealRoot);
  if (root.length !== 32) throw new Error('Reveal root R must be 32 bytes');
  return taggedHash(RESCUE_SDP_TAG, Buffer.concat([Buffer.from([secretType]), Buffer.from(secretBytes), root]));
}

function buildRescueCommitmentScript(aid, sdp, revealRoot) {
  const a = Buffer.from(aid);
  const s = Buffer.from(sdp);
  const r = Buffer.from(revealRoot);
  if (a.length !== 32 || s.length !== 32 || r.length !== 32) {
    throw new Error('AID, SDP, and reveal root R must each be 32 bytes');
  }
  const payload = Buffer.concat([RESCUE_COMMIT_MAGIC, a, s, r]); // 100 bytes
  return Buffer.concat([Buffer.from([0x6a, 0x4c, payload.length]), payload]); // 103 bytes
}

module.exports = {
  MAINNET_PQ_ACTIVATION_HEIGHT,
  MAINNET_RESCUE_ACTIVATION_HEIGHT,
  MAINNET_PQ_REORG_MARGIN,
  HARDENED,
  PQ_COIN_TYPE_MAINNET,
  PQ_COIN_TYPE_TESTNET,
  P2WPQH_WITNESS_VERSION,
  P2WPQH_PROGRAM_SIZE,
  PARAM_SET_SLH_DSA_SHA2_128S,
  PQ_SIGHASH_DEFAULT,
  PQ_SIGHASH_ALL,
  PQ_SIGHASH_NONE,
  PQ_SIGHASH_SINGLE,
  PQ_SIGHASH_ANYONECANPAY,
  P2WPQH_SIG_PAYLOAD_DEFAULT_LEN,
  P2WPQH_SIG_PAYLOAD_EXPLICIT_LEN,
  P2WPQH_WITNESS_SIZE_EST,
  P2WPQH_INPUT_WEIGHT_EST,
  P2WPQH_INPUT_VBYTES_EST,
  P2WPQH_OUTPUT_SIZE,
  MAX_STANDARD_TX_WEIGHT,
  RESCUE_COMMIT_MAGIC,
  RESCUE_COMMIT_BURN,
  MAX_RESCUE_COMMIT_BURN,
  RESCUE_SECRET_KEY,
  RESCUE_SECRET_BIP32_NODE,
  RESCUE_SECRET_BIP32_SEED,
  sha256,
  taggedHash,
  isPQConsensusActive,
  isPQWalletSafe,
  p2wpqhEconomicDustSats,
  p2wpqhProgram,
  p2wpqhScriptFromProgram,
  p2wpqhScript,
  isP2WPQHScript,
  encodeP2WPQH,
  pubkeyToP2WPQH,
  decodeP2WPQH,
  isP2WPQHAddress,
  marsAddressToOutputScript,
  marsOutputScriptToAddress,
  marsAddressToScripthash,
  parsePQPath,
  pqKeyPath,
  PQHDNode,
  decodePQNodeId,
  isValidPQSighashType,
  signatureHashPQ,
  buildP2WPQHWitness,
  signP2WPQHInput,
  computeRescueAid,
  computeRescueSdp,
  buildRescueCommitmentScript,
};
