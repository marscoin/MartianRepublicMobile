/**
 * Pure-JavaScript FIPS 205 SLH-DSA-SHA2-128s implementation for MarsWallet (React Native & Node).
 *
 * Parameter set: SLH-DSA-SHA2-128s (param_set_id = 0x01, Marscoin Core v29.0 P2WPQH)
 *   n = 16, h = 63, d = 7, h' = 9, a = 12, k = 14, lg_w = 4 (w = 16), len = 35, m = 30
 *   PK = 32 bytes (PK.seed || PK.root), SK = 64 bytes (SK.seed || SK.prf || PK.seed || PK.root),
 *   Signature = 7856 bytes (raw FIPS 205), P2WPQH payload = 1B param_id || 7856B sig.
 *
 * Zero native dependencies: runs identically on iOS/Android Hermes, JSC, and Node.js.
 * Verified byte-for-byte against all 30 NIST ACVP FIPS 205 SLH-DSA-SHA2-128s vectors.
 */

const PARAM_SET_SLH_DSA_SHA2_128S = 0x01;
const P2WPQH_SIG_CONTEXT = Buffer.from('Marscoin/P2WPQH/v1', 'ascii');

const N = 16;
const H = 63;
const D = 7;
const HP = 9; // h' = h / d
const A = 12;
const K = 14;
const W = 16;
const LEN1 = 32; // 2 * N
const LEN2 = 3;
const LEN = 35; // LEN1 + LEN2
const M = 30;
const PK_SIZE = 32;
const SK_SIZE = 64;
const SIG_SIZE = 7856; // N + K*(A+1)*N + (H + D*LEN)*N = 16 + 2912 + 4928 = 7856

// ADRS types (FIPS 205 Table 1)
const ADRS_WOTS_HASH = 0;
const ADRS_WOTS_PK = 1;
const ADRS_TREE = 2;
const ADRS_FORS_TREE = 3;
const ADRS_FORS_ROOTS = 4;
const ADRS_WOTS_PRF = 5;
const ADRS_FORS_PRF = 6;

// SHA-256 constants
const SHA256_K = new Int32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const SHA256_IV = new Int32Array([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
  0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
]);

// Reusable working schedule buffer for single-threaded synchronous hashing
const _W = new Int32Array(64);
const _S = new Int32Array(8);
const _BLK = new Uint8Array(64);

function sha256Compress(state, block, offset) {
  let i;
  for (i = 0; i < 16; i++) {
    const j = offset + (i << 2);
    _W[i] = (block[j] << 24) | (block[j + 1] << 16) | (block[j + 2] << 8) | block[j + 3];
  }
  for (i = 16; i < 64; i++) {
    const w15 = _W[i - 15];
    const s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3);
    const w2 = _W[i - 2];
    const s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
    _W[i] = (_W[i - 16] + s0 + _W[i - 7] + s1) | 0;
  }

  let a = state[0];
  let b = state[1];
  let c = state[2];
  let d = state[3];
  let e = state[4];
  let f = state[5];
  let g = state[6];
  let h = state[7];

  for (i = 0; i < 64; i++) {
    const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
    const ch = (e & f) ^ (~e & g);
    const t1 = (h + S1 + ch + SHA256_K[i] + _W[i]) | 0;
    const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
    const maj = (a & b) ^ (a & c) ^ (b & c);
    const t2 = (S0 + maj) | 0;

    h = g;
    g = f;
    f = e;
    e = (d + t1) | 0;
    d = c;
    c = b;
    b = a;
    a = (t1 + t2) | 0;
  }

  state[0] = (state[0] + a) | 0;
  state[1] = (state[1] + b) | 0;
  state[2] = (state[2] + c) | 0;
  state[3] = (state[3] + d) | 0;
  state[4] = (state[4] + e) | 0;
  state[5] = (state[5] + f) | 0;
  state[6] = (state[6] + g) | 0;
  state[7] = (state[7] + h) | 0;
}

function writeStateN(state, out, outOff) {
  for (let i = 0; i < 4; i++) {
    const v = state[i];
    const j = outOff + (i << 2);
    out[j] = (v >>> 24) & 0xff;
    out[j + 1] = (v >>> 16) & 0xff;
    out[j + 2] = (v >>> 8) & 0xff;
    out[j + 3] = v & 0xff;
  }
}

function writeState32(state, out, outOff) {
  for (let i = 0; i < 8; i++) {
    const v = state[i];
    const j = outOff + (i << 2);
    out[j] = (v >>> 24) & 0xff;
    out[j + 1] = (v >>> 16) & 0xff;
    out[j + 2] = (v >>> 8) & 0xff;
    out[j + 3] = v & 0xff;
  }
}

function sha256Chunks(chunks) {
  const state = new Int32Array(SHA256_IV);
  const block = new Uint8Array(64);
  let blkLen = 0;
  let totalBytes = 0;

  for (let c = 0; c < chunks.length; c++) {
    const chunk = chunks[c];
    let pos = 0;
    const len = chunk.length;
    totalBytes += len;
    if (blkLen > 0) {
      const take = Math.min(64 - blkLen, len);
      block.set(chunk.subarray(0, take), blkLen);
      blkLen += take;
      pos += take;
      if (blkLen === 64) {
        sha256Compress(state, block, 0);
        blkLen = 0;
      }
    }
    while (pos + 64 <= len) {
      sha256Compress(state, chunk, pos);
      pos += 64;
    }
    if (pos < len) {
      block.set(chunk.subarray(pos), 0);
      blkLen = len - pos;
    }
  }

  block[blkLen++] = 0x80;
  if (blkLen > 56) {
    block.fill(0, blkLen, 64);
    sha256Compress(state, block, 0);
    blkLen = 0;
  }
  block.fill(0, blkLen, 56);
  const bitHi = Math.floor(totalBytes / 0x20000000);
  const bitLo = (totalBytes << 3) >>> 0;
  block[56] = (bitHi >>> 24) & 0xff;
  block[57] = (bitHi >>> 16) & 0xff;
  block[58] = (bitHi >>> 8) & 0xff;
  block[59] = bitHi & 0xff;
  block[60] = (bitLo >>> 24) & 0xff;
  block[61] = (bitLo >>> 16) & 0xff;
  block[62] = (bitLo >>> 8) & 0xff;
  block[63] = bitLo & 0xff;
  sha256Compress(state, block, 0);

  const out = new Uint8Array(32);
  writeState32(state, out, 0);
  return out;
}

function hmacSha256(key, chunks) {
  const ipad = new Uint8Array(64);
  const opad = new Uint8Array(64);
  ipad.fill(0x36);
  opad.fill(0x5c);
  for (let i = 0; i < key.length; i++) {
    ipad[i] ^= key[i];
    opad[i] ^= key[i];
  }
  const inner = sha256Chunks([ipad].concat(chunks));
  return sha256Chunks([opad, inner]);
}

function precomputePkSeedMidstate(pkSeed) {
  const state = new Int32Array(SHA256_IV);
  const block = new Uint8Array(64);
  block.set(pkSeed.subarray(0, N), 0);
  sha256Compress(state, block, 0);
  return state;
}

// ---------------------------------------------------------------------------
// 22-byte compressed ADRS (ADRSc) helpers for SLH-DSA-SHA2-128s
// Layout:
//   [0]      layer address (1B, low byte of u32 layer)
//   [1..8]   tree address  (8B big-endian, low 64 bits of 96-bit tree)
//   [9]      type          (1B)
//   [10..13] word 5: keyPairAddress (4B BE)
//   [14..17] word 6: chainAddress / treeHeight (4B BE)
//   [18..21] word 7: hashAddress  / treeIndex  (4B BE)
// ---------------------------------------------------------------------------

function setU32BE(buf, off, val) {
  buf[off] = (val >>> 24) & 0xff;
  buf[off + 1] = (val >>> 16) & 0xff;
  buf[off + 2] = (val >>> 8) & 0xff;
  buf[off + 3] = val & 0xff;
}

function adrsSetLayer(adrsc, layer) {
  adrsc[0] = layer & 0xff;
}

function adrsSetTree(adrsc, treeBigInt) {
  let t = treeBigInt;
  for (let i = 8; i >= 1; i--) {
    adrsc[i] = Number(t & 0xffn);
    t >>= 8n;
  }
}

function adrsSetTypeAndClear(adrsc, type) {
  adrsc[9] = type & 0xff;
  adrsc.fill(0, 10, 22);
}

function adrsSetTypeAndClearNotKP(adrsc, type) {
  adrsc[9] = type & 0xff;
  adrsc.fill(0, 14, 22);
}

function adrsSetKeyPair(adrsc, kp) {
  setU32BE(adrsc, 10, kp);
}

function adrsSetChainOrHeight(adrsc, v) {
  setU32BE(adrsc, 14, v);
}

function adrsSetHashOrIndex(adrsc, v) {
  setU32BE(adrsc, 18, v);
}

// Fast single-block F / PRF: SHA256(midstate || ADRSc(22) || M1(16)) -> 16B
function sha2F(midstate, adrsc, m1, m1Off, out, outOff) {
  _S.set(midstate);
  _BLK.set(adrsc, 0);
  for (let i = 0; i < 16; i++) _BLK[22 + i] = m1[m1Off + i];
  _BLK[38] = 0x80;
  _BLK.fill(0, 39, 62);
  // Total length = 64 + 38 = 102 bytes = 816 bits = 0x0330
  _BLK[62] = 0x03;
  _BLK[63] = 0x30;
  sha256Compress(_S, _BLK, 0);
  writeStateN(_S, out, outOff);
}

// Fast single-block H: SHA256(midstate || ADRSc(22) || M1(16) || M2(16)) -> 16B
function sha2H(midstate, adrsc, m1, m1Off, m2, m2Off, out, outOff) {
  _S.set(midstate);
  _BLK.set(adrsc, 0);
  for (let i = 0; i < 16; i++) {
    _BLK[22 + i] = m1[m1Off + i];
    _BLK[38 + i] = m2[m2Off + i];
  }
  _BLK[54] = 0x80;
  _BLK.fill(0, 55, 62);
  // Total length = 64 + 54 = 118 bytes = 944 bits = 0x03b0
  _BLK[62] = 0x03;
  _BLK[63] = 0xb0;
  sha256Compress(_S, _BLK, 0);
  writeStateN(_S, out, outOff);
}

// Multi-block T_l: SHA256(midstate || ADRSc(22) || msg(len)) -> 16B
function sha2Tl(midstate, adrsc, msg, msgLen, out, outOff) {
  _S.set(midstate);
  const totalBytes = 64 + 22 + msgLen;
  _BLK.set(adrsc, 0);
  let blkLen = 22;
  let pos = 0;

  const firstTake = Math.min(64 - blkLen, msgLen);
  _BLK.set(msg.subarray(0, firstTake), blkLen);
  blkLen += firstTake;
  pos += firstTake;
  if (blkLen === 64) {
    sha256Compress(_S, _BLK, 0);
    blkLen = 0;
  }
  while (pos + 64 <= msgLen) {
    sha256Compress(_S, msg, pos);
    pos += 64;
  }
  if (pos < msgLen) {
    _BLK.set(msg.subarray(pos, msgLen), 0);
    blkLen = msgLen - pos;
  }

  _BLK[blkLen++] = 0x80;
  if (blkLen > 56) {
    _BLK.fill(0, blkLen, 64);
    sha256Compress(_S, _BLK, 0);
    blkLen = 0;
  }
  _BLK.fill(0, blkLen, 56);
  const bitLo = (totalBytes << 3) >>> 0;
  _BLK[56] = 0;
  _BLK[57] = 0;
  _BLK[58] = 0;
  _BLK[59] = 0;
  _BLK[60] = (bitLo >>> 24) & 0xff;
  _BLK[61] = (bitLo >>> 16) & 0xff;
  _BLK[62] = (bitLo >>> 8) & 0xff;
  _BLK[63] = bitLo & 0xff;
  sha256Compress(_S, _BLK, 0);
  writeStateN(_S, out, outOff);
}

function sha2PrfMsg(skPrf, optRand, msg, ctx) {
  const chunks = [optRand];
  if (ctx !== null && ctx !== undefined) {
    chunks.push(new Uint8Array([0, ctx.length & 0xff]), ctx);
  }
  chunks.push(msg);
  return hmacSha256(skPrf, chunks).subarray(0, N);
}

function sha2HMsg(r, pkSeed, pkRoot, msg, ctx) {
  const chunks = [r, pkSeed, pkRoot];
  if (ctx !== null && ctx !== undefined) {
    chunks.push(new Uint8Array([0, ctx.length & 0xff]), ctx);
  }
  chunks.push(msg);
  const inner = sha256Chunks(chunks);

  // MGF1-SHA-256(R || PK.seed || inner, m=30): only 1 counter block (c=0) since m=30 <= 32
  const mgfIn = new Uint8Array(N + N + 32 + 4);
  mgfIn.set(r, 0);
  mgfIn.set(pkSeed, N);
  mgfIn.set(inner, 2 * N);
  // counter 0 already zero-filled
  return sha256Chunks([mgfIn]).subarray(0, M);
}

// ---------------------------------------------------------------------------
// WOTS+ (w = 16, len = 35)
// ---------------------------------------------------------------------------

function wotsChain(midstate, adrsc, buf, off, start, steps) {
  for (let i = start; i < start + steps; i++) {
    adrsSetHashOrIndex(adrsc, i);
    sha2F(midstate, adrsc, buf, off, buf, off);
  }
}

function wotsBaseW(msg, outLen, out) {
  let csum = 0;
  for (let i = 0; i < N; i++) {
    const b = msg[i];
    const hi = (b >>> 4) & 0xf;
    const lo = b & 0xf;
    out[2 * i] = hi;
    out[2 * i + 1] = lo;
    csum += (W - 1 - hi) + (W - 1 - lo);
  }
  // LEN2 = 3 nibbles for w=16, len1=32 (max csum = 480 < 4096)
  out[32] = (csum >>> 8) & 0xf;
  out[33] = (csum >>> 4) & 0xf;
  out[34] = csum & 0xf;
}

function wotsPkGen(midstate, skSeed, adrsc, kp, out, outOff) {
  const pkBuf = new Uint8Array(LEN * N);
  const skAdrs = new Uint8Array(adrsc);
  adrsSetTypeAndClear(skAdrs, ADRS_WOTS_PRF);
  adrsSetKeyPair(skAdrs, kp);

  const hashAdrs = new Uint8Array(adrsc);
  adrsSetTypeAndClear(hashAdrs, ADRS_WOTS_HASH);
  adrsSetKeyPair(hashAdrs, kp);

  for (let i = 0; i < LEN; i++) {
    adrsSetChainOrHeight(skAdrs, i);
    sha2F(midstate, skAdrs, skSeed, 0, pkBuf, i * N);
    adrsSetChainOrHeight(hashAdrs, i);
    wotsChain(midstate, hashAdrs, pkBuf, i * N, 0, W - 1);
  }

  const pkAdrs = new Uint8Array(adrsc);
  adrsSetTypeAndClear(pkAdrs, ADRS_WOTS_PK);
  adrsSetKeyPair(pkAdrs, kp);
  sha2Tl(midstate, pkAdrs, pkBuf, LEN * N, out, outOff);
}

function wotsSign(midstate, skSeed, adrsc, kp, msg, sigOut, sigOff) {
  const lengths = new Uint8Array(LEN);
  wotsBaseW(msg, LEN, lengths);

  const skAdrs = new Uint8Array(adrsc);
  adrsSetTypeAndClear(skAdrs, ADRS_WOTS_PRF);
  adrsSetKeyPair(skAdrs, kp);

  const hashAdrs = new Uint8Array(adrsc);
  adrsSetTypeAndClear(hashAdrs, ADRS_WOTS_HASH);
  adrsSetKeyPair(hashAdrs, kp);

  for (let i = 0; i < LEN; i++) {
    adrsSetChainOrHeight(skAdrs, i);
    sha2F(midstate, skAdrs, skSeed, 0, sigOut, sigOff + i * N);
    adrsSetChainOrHeight(hashAdrs, i);
    wotsChain(midstate, hashAdrs, sigOut, sigOff + i * N, 0, lengths[i]);
  }
}

function wotsPkFromSig(midstate, adrsc, kp, sig, sigOff, msg, out, outOff) {
  const lengths = new Uint8Array(LEN);
  wotsBaseW(msg, LEN, lengths);

  const tmp = new Uint8Array(LEN * N);
  const hashAdrs = new Uint8Array(adrsc);
  adrsSetTypeAndClear(hashAdrs, ADRS_WOTS_HASH);
  adrsSetKeyPair(hashAdrs, kp);

  for (let i = 0; i < LEN; i++) {
    tmp.set(sig.subarray(sigOff + i * N, sigOff + (i + 1) * N), i * N);
    adrsSetChainOrHeight(hashAdrs, i);
    wotsChain(midstate, hashAdrs, tmp, i * N, lengths[i], W - 1 - lengths[i]);
  }

  const pkAdrs = new Uint8Array(adrsc);
  adrsSetTypeAndClear(pkAdrs, ADRS_WOTS_PK);
  adrsSetKeyPair(pkAdrs, kp);
  sha2Tl(midstate, pkAdrs, tmp, LEN * N, out, outOff);
}

// ---------------------------------------------------------------------------
// XMSS (h' = 9, 512 leaves)
// ---------------------------------------------------------------------------

function xmssSignAndRoot(midstate, skSeed, adrsc, idxLeaf, msg, sigOut, sigOff, rootOut) {
  // If msg != null, produce WOTS+ signature at sigOff and auth path at sigOff + LEN*N
  if (msg !== null) {
    wotsSign(midstate, skSeed, adrsc, idxLeaf, msg, sigOut, sigOff);
  }
  const authOff = sigOff + LEN * N;

  // Iterative treehash stack (height <= HP = 9)
  const stack = new Uint8Array((HP + 1) * N);
  const heights = new Uint8Array(HP + 1);
  let sp = 0;

  const treeAdrs = new Uint8Array(adrsc);
  adrsSetTypeAndClear(treeAdrs, ADRS_TREE);

  const numLeaves = 1 << HP;
  const node = new Uint8Array(N);

  for (let leaf = 0; leaf < numLeaves; leaf++) {
    wotsPkGen(midstate, skSeed, adrsc, leaf, node, 0);
    let h = 0;
    let idx = leaf;

    if (msg !== null && idx === (idxLeaf ^ 1)) {
      sigOut.set(node, authOff);
    }

    while (sp > 0 && heights[sp - 1] === h) {
      idx >>>= 1;
      h++;
      adrsSetChainOrHeight(treeAdrs, h);
      adrsSetHashOrIndex(treeAdrs, idx);
      sha2H(midstate, treeAdrs, stack, (sp - 1) * N, node, 0, node, 0);
      sp--;
      if (msg !== null && h < HP && idx === ((idxLeaf >>> h) ^ 1)) {
        sigOut.set(node, authOff + h * N);
      }
    }

    stack.set(node, sp * N);
    heights[sp] = h;
    sp++;
  }

  rootOut.set(stack.subarray(0, N), 0);
}

function xmssPkFromSig(midstate, adrsc, idxLeaf, sig, sigOff, msg, out) {
  const node = new Uint8Array(N);
  wotsPkFromSig(midstate, adrsc, idxLeaf, sig, sigOff, msg, node, 0);

  const authOff = sigOff + LEN * N;
  const treeAdrs = new Uint8Array(adrsc);
  adrsSetTypeAndClear(treeAdrs, ADRS_TREE);

  let idx = idxLeaf;
  for (let h = 0; h < HP; h++) {
    const isRight = (idx & 1) === 1;
    idx >>>= 1;
    adrsSetChainOrHeight(treeAdrs, h + 1);
    adrsSetHashOrIndex(treeAdrs, idx);
    if (isRight) {
      sha2H(midstate, treeAdrs, sig, authOff + h * N, node, 0, node, 0);
    } else {
      sha2H(midstate, treeAdrs, node, 0, sig, authOff + h * N, node, 0);
    }
  }
  out.set(node, 0);
}

// ---------------------------------------------------------------------------
// FORS (k = 14 trees, a = 12 => 4096 leaves per tree)
// ---------------------------------------------------------------------------

function forsIndicesFromDigest(md) {
  // Extract K = 14 12-bit big-endian indices from first 21 bytes of md
  const indices = new Uint32Array(K);
  let bitPos = 0;
  for (let i = 0; i < K; i++) {
    let acc = 0;
    for (let b = 0; b < A; b++) {
      const byteIdx = bitPos >>> 3;
      const bitIdx = 7 - (bitPos & 7);
      acc = (acc << 1) | ((md[byteIdx] >>> bitIdx) & 1);
      bitPos++;
    }
    indices[i] = acc;
  }
  return indices;
}

function forsSignAndPk(midstate, skSeed, adrsc, md, sigOut, sigOff, pkOut) {
  const indices = forsIndicesFromDigest(md);
  const roots = new Uint8Array(K * N);

  const prfAdrs = new Uint8Array(adrsc);
  adrsSetTypeAndClearNotKP(prfAdrs, ADRS_FORS_PRF);

  const treeAdrs = new Uint8Array(adrsc);
  adrsSetTypeAndClearNotKP(treeAdrs, ADRS_FORS_TREE);

  const stack = new Uint8Array((A + 1) * N);
  const heights = new Uint8Array(A + 1);
  const leafBuf = new Uint8Array(N);
  const numLeaves = 1 << A;

  let curSigOff = sigOff;
  for (let t = 0; t < K; t++) {
    const targetLeaf = indices[t];
    const baseIdx = t * numLeaves;
    const authOff = curSigOff + N;
    let sp = 0;

    for (let j = 0; j < numLeaves; j++) {
      const treeIdx = baseIdx + j;
      adrsSetChainOrHeight(prfAdrs, 0);
      adrsSetHashOrIndex(prfAdrs, treeIdx);
      sha2F(midstate, prfAdrs, skSeed, 0, leafBuf, 0);

      if (j === targetLeaf) {
        sigOut.set(leafBuf, curSigOff);
      }

      // Leaf hash: F(PK.seed, FORS_TREE adrs(0, treeIdx), sk)
      adrsSetChainOrHeight(treeAdrs, 0);
      adrsSetHashOrIndex(treeAdrs, treeIdx);
      sha2F(midstate, treeAdrs, leafBuf, 0, leafBuf, 0);

      let h = 0;
      let idx = j;
      if (idx === (targetLeaf ^ 1)) {
        sigOut.set(leafBuf, authOff);
      }

      while (sp > 0 && heights[sp - 1] === h) {
        idx >>>= 1;
        h++;
        adrsSetChainOrHeight(treeAdrs, h);
        adrsSetHashOrIndex(treeAdrs, (baseIdx >>> h) + idx);
        sha2H(midstate, treeAdrs, stack, (sp - 1) * N, leafBuf, 0, leafBuf, 0);
        sp--;
        if (h < A && idx === ((targetLeaf >>> h) ^ 1)) {
          sigOut.set(leafBuf, authOff + h * N);
        }
      }

      stack.set(leafBuf, sp * N);
      heights[sp] = h;
      sp++;
    }

    roots.set(stack.subarray(0, N), t * N);
    curSigOff += (A + 1) * N;
  }

  const rootsAdrs = new Uint8Array(adrsc);
  adrsSetTypeAndClearNotKP(rootsAdrs, ADRS_FORS_ROOTS);
  sha2Tl(midstate, rootsAdrs, roots, K * N, pkOut, 0);
}

function forsPkFromSig(midstate, adrsc, sig, sigOff, md, pkOut) {
  const indices = forsIndicesFromDigest(md);
  const roots = new Uint8Array(K * N);

  const treeAdrs = new Uint8Array(adrsc);
  adrsSetTypeAndClearNotKP(treeAdrs, ADRS_FORS_TREE);

  const node = new Uint8Array(N);
  const numLeaves = 1 << A;

  let curOff = sigOff;
  for (let t = 0; t < K; t++) {
    let idx = indices[t];
    const baseIdx = t * numLeaves;
    adrsSetChainOrHeight(treeAdrs, 0);
    adrsSetHashOrIndex(treeAdrs, baseIdx + idx);
    sha2F(midstate, treeAdrs, sig, curOff, node, 0);

    const authOff = curOff + N;
    for (let h = 0; h < A; h++) {
      const isRight = (idx & 1) === 1;
      idx >>>= 1;
      adrsSetChainOrHeight(treeAdrs, h + 1);
      adrsSetHashOrIndex(treeAdrs, (baseIdx >>> (h + 1)) + idx);
      if (isRight) {
        sha2H(midstate, treeAdrs, sig, authOff + h * N, node, 0, node, 0);
      } else {
        sha2H(midstate, treeAdrs, node, 0, sig, authOff + h * N, node, 0);
      }
    }
    roots.set(node, t * N);
    curOff += (A + 1) * N;
  }

  const rootsAdrs = new Uint8Array(adrsc);
  adrsSetTypeAndClearNotKP(rootsAdrs, ADRS_FORS_ROOTS);
  sha2Tl(midstate, rootsAdrs, roots, K * N, pkOut, 0);
}

// ---------------------------------------------------------------------------
// Public FIPS 205 SLH-DSA-SHA2-128s API
// ---------------------------------------------------------------------------

function toU8(input, expectedLen, label) {
  const u8 = input instanceof Uint8Array ? input : Uint8Array.from(Buffer.from(input));
  if (expectedLen !== null && u8.length !== expectedLen) {
    throw new Error(`${label} must be ${expectedLen} bytes, got ${u8.length}`);
  }
  return u8;
}

function splitDigest(digest) {
  // For SLH-DSA-SHA2-128s:
  //   ka = 14 * 12 = 168 bits = 21 bytes (FORS md)
  //   tree bits = h - h' = 63 - 9 = 54 bits -> ceil(54/8) = 7 bytes, masked to 54 bits
  //   leaf bits = h' = 9 bits -> ceil(9/8) = 2 bytes, masked to 9 bits
  const md = digest.subarray(0, 21);
  let idxTree = 0n;
  for (let i = 21; i < 28; i++) {
    idxTree = (idxTree << 8n) | BigInt(digest[i]);
  }
  idxTree &= (1n << 54n) - 1n;

  const idxLeaf = ((digest[28] << 8) | digest[29]) & ((1 << HP) - 1);
  return { md, idxTree, idxLeaf };
}

function keygenFromSeeds(skSeedIn, skPrfIn, pkSeedIn) {
  const skSeed = toU8(skSeedIn, N, 'skSeed');
  const skPrf = toU8(skPrfIn, N, 'skPrf');
  const pkSeed = toU8(pkSeedIn, N, 'pkSeed');

  const midstate = precomputePkSeedMidstate(pkSeed);
  const adrsc = new Uint8Array(22);
  adrsSetLayer(adrsc, D - 1);
  adrsSetTree(adrsc, 0n);

  const root = new Uint8Array(N);
  xmssSignAndRoot(midstate, skSeed, adrsc, 0, null, null, 0, root);

  const pk = Buffer.alloc(PK_SIZE);
  pk.set(pkSeed, 0);
  pk.set(root, N);

  const sk = Buffer.alloc(SK_SIZE);
  sk.set(skSeed, 0);
  sk.set(skPrf, N);
  sk.set(pkSeed, 2 * N);
  sk.set(root, 3 * N);

  return { pk, sk };
}

function signPureRaw(skIn, msgIn, contextIn = Buffer.alloc(0), addrndIn = null) {
  const sk = toU8(skIn, SK_SIZE, 'sk');
  const msg = toU8(msgIn, null, 'msg');
  const ctx = contextIn === null ? null : toU8(contextIn, null, 'context');
  if (ctx !== null && ctx.length > 255) {
    throw new Error('SLH-DSA context length must be <= 255 bytes');
  }

  const skSeed = sk.subarray(0, N);
  const skPrf = sk.subarray(N, 2 * N);
  const pkSeed = sk.subarray(2 * N, 3 * N);
  const pkRoot = sk.subarray(3 * N, 4 * N);

  const optRand = addrndIn !== null && addrndIn !== undefined ? toU8(addrndIn, N, 'addrnd') : pkSeed;
  const r = sha2PrfMsg(skPrf, optRand, msg, ctx);
  const digest = sha2HMsg(r, pkSeed, pkRoot, msg, ctx);
  const { md, idxTree, idxLeaf } = splitDigest(digest);

  const sig = new Uint8Array(SIG_SIZE);
  sig.set(r, 0);

  const midstate = precomputePkSeedMidstate(pkSeed);
  const adrsc = new Uint8Array(22);
  adrsSetLayer(adrsc, 0);
  adrsSetTree(adrsc, idxTree);
  adrsSetKeyPair(adrsc, idxLeaf);

  const curRoot = new Uint8Array(N);
  forsSignAndPk(midstate, skSeed, adrsc, md, sig, N, curRoot);

  // Hypertree signatures (d = 7 layers)
  let off = N + K * (A + 1) * N;
  let tree = idxTree;
  let leaf = idxLeaf;
  for (let layer = 0; layer < D; layer++) {
    adrsSetLayer(adrsc, layer);
    adrsSetTree(adrsc, tree);
    xmssSignAndRoot(midstate, skSeed, adrsc, leaf, curRoot, sig, off, curRoot);
    off += (LEN + HP) * N;
    leaf = Number(tree & BigInt((1 << HP) - 1));
    tree >>= BigInt(HP);
  }

  return Buffer.from(sig);
}

function verifyPureRaw(pkIn, msgIn, sigIn, contextIn = Buffer.alloc(0)) {
  if (!pkIn || !sigIn) return false;
  let pk, msg, sig, ctx;
  try {
    pk = toU8(pkIn, PK_SIZE, 'pk');
    msg = toU8(msgIn, null, 'msg');
    sig = toU8(sigIn, SIG_SIZE, 'sig');
    ctx = contextIn === null ? null : toU8(contextIn, null, 'context');
  } catch (_) {
    return false;
  }
  if (ctx !== null && ctx.length > 255) return false;

  const pkSeed = pk.subarray(0, N);
  const pkRoot = pk.subarray(N, 2 * N);
  const r = sig.subarray(0, N);

  const digest = sha2HMsg(r, pkSeed, pkRoot, msg, ctx);
  const { md, idxTree, idxLeaf } = splitDigest(digest);

  const midstate = precomputePkSeedMidstate(pkSeed);
  const adrsc = new Uint8Array(22);
  adrsSetLayer(adrsc, 0);
  adrsSetTree(adrsc, idxTree);
  adrsSetKeyPair(adrsc, idxLeaf);

  const curRoot = new Uint8Array(N);
  forsPkFromSig(midstate, adrsc, sig, N, md, curRoot);

  let off = N + K * (A + 1) * N;
  let tree = idxTree;
  let leaf = idxLeaf;
  for (let layer = 0; layer < D; layer++) {
    adrsSetLayer(adrsc, layer);
    adrsSetTree(adrsc, tree);
    xmssPkFromSig(midstate, adrsc, leaf, sig, off, curRoot, curRoot);
    off += (LEN + HP) * N;
    leaf = Number(tree & BigInt((1 << HP) - 1));
    tree >>= BigInt(HP);
  }

  // Constant-time root comparison
  let diff = 0;
  for (let i = 0; i < N; i++) {
    diff |= curRoot[i] ^ pkRoot[i];
  }
  return diff === 0;
}

function signMessage(sk, msg, { paramSetId = PARAM_SET_SLH_DSA_SHA2_128S, context = P2WPQH_SIG_CONTEXT, addrnd = null } = {}) {
  if (paramSetId !== PARAM_SET_SLH_DSA_SHA2_128S) {
    throw new Error(`Unsupported PQ parameter set id: 0x${Number(paramSetId).toString(16)}`);
  }
  const rawSig = signPureRaw(sk, msg, context, addrnd);
  // Self-verify before releasing signature (parity with Core audit L7)
  const pk = Buffer.from(toU8(sk, SK_SIZE, 'sk').subarray(2 * N, 4 * N));
  if (!verifyPureRaw(pk, msg, rawSig, context)) {
    throw new Error('SLH-DSA signature self-verification failed');
  }
  return Buffer.concat([Buffer.from([paramSetId]), rawSig]);
}

function verifyMessage(pk, msg, sigPayload, { context = P2WPQH_SIG_CONTEXT } = {}) {
  if (!sigPayload || sigPayload.length !== 1 + SIG_SIZE) return false;
  if (sigPayload[0] !== PARAM_SET_SLH_DSA_SHA2_128S) return false;
  return verifyPureRaw(pk, msg, sigPayload.subarray(1), context);
}

module.exports = {
  PARAM_SET_SLH_DSA_SHA2_128S,
  P2WPQH_SIG_CONTEXT,
  PK_SIZE,
  SK_SIZE,
  SIG_SIZE,
  keygenFromSeeds,
  signPureRaw,
  verifyPureRaw,
  signMessage,
  verifyMessage,
};
