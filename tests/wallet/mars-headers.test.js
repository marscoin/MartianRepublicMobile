import {
  MARS_CHECKPOINT,
  MIN_DIFFICULTY,
  MIN_WORK_PER_CONFIRMATION,
  assertHeaderWork,
  bitsToTarget,
  chainWork,
  headerId,
  parseHeader,
  targetDifficulty,
  verifyHeaderChain,
} from '../../blue_modules/swap/mars-headers';

// Four consecutive Marscoin mainnet headers (heights 3598231 to 3598234),
// exactly as served by an Electrum server on 2026-11-09.
const fixture = require('./fixtures/mars-headers.json');
const heights = Object.keys(fixture).sort();
const real = heights.map(height => fixture[height]);

// Flip one byte at a position in a hex string.
const corrupt = (hex, byte) => {
  const buffer = Buffer.from(hex, 'hex');
  buffer[byte] ^= 0x01;
  return buffer.toString('hex');
};

describe('Marscoin proof of work', () => {
  it('accepts real merge-mined headers and their linkage', () => {
    const headers = verifyHeaderChain(real);
    expect(headers).toHaveLength(4);
    for (const header of headers) {
      expect(header.auxpow).not.toBeNull();
      // The node reported a difficulty of about 73,000 to 130,000 around these blocks.
      expect(targetDifficulty(bitsToTarget(header.bits))).toBeGreaterThan(50000);
      expect(targetDifficulty(bitsToTarget(header.bits))).toBeLessThan(200000);
      expect(MIN_DIFFICULTY).toBeLessThan(50000);
    }
    expect(headers[1].previous.equals(headers[0].hash)).toBe(true);
  });

  it('names each verified block by its hash and the difficulty it was mined at', () => {
    const headers = verifyHeaderChain(real);
    // Block 3598231 as explore.marscoin.org shows it.
    expect(headers[0].id).toBe('cd97a90109cc5083e560793bc0421def5cb352bbf83d7e4f48f4132f0d46b5ba');
    expect(headerId(real[0])).toBe(headers[0].id);
    expect(headers[3].id).toBe('ffec44a2e27d9bf7d0d6f44b086096baef02e90fd4285106c3e397469feb202d');
    expect(chainWork(headers)).toBeCloseTo(headers.reduce((sum, header) => sum + targetDifficulty(bitsToTarget(header.bits)), 0));
    // Four real blocks carry far more than four confirmations' worth of required work.
    expect(chainWork(headers)).toBeGreaterThan(4 * MIN_WORK_PER_CONFIRMATION);
    expect(() => headerId('00')).toThrow('Invalid block header');
  });

  it('hard-codes a real, mined block as its checkpoint', () => {
    const checkpoint = require('./fixtures/mars-checkpoint.json');
    // The header as electrum.marscoin.org served it on 2026-11-30.
    expect(MARS_CHECKPOINT).toEqual({ height: checkpoint.height, hash: checkpoint.hash });
    const [header] = verifyHeaderChain([checkpoint.header]);
    expect(header.id).toBe(MARS_CHECKPOINT.hash);
    expect(header.auxpow).not.toBeNull();
    expect(header.difficulty).toBeGreaterThan(MIN_WORK_PER_CONFIRMATION);
    expect(MARS_CHECKPOINT.height).toBeGreaterThan(Number(heights[heights.length - 1]));
  });

  it('accepts the lowest-difficulty real blocks one by one, but asks for real work in total', () => {
    // The lowest block between 2026-10-29 and 2026-11-30 claimed 4,970; the old
    // floor of 8,000 refused 174 real blocks in that month.
    expect(MIN_DIFFICULTY).toBeLessThan(4970);
    // Two confirmations now need five times the work two blocks at the old floor carried.
    expect(2 * MIN_WORK_PER_CONFIRMATION).toBeGreaterThanOrEqual(5 * 2 * 8000);
  });

  it('rejects a header whose contents were altered after mining', () => {
    // Changing the Marscoin merkle root changes the block hash the parent committed to.
    expect(() => assertHeaderWork(parseHeader(corrupt(real[0], 40)))).toThrow('lacks proof of work');
    // Changing the parent header breaks either its link to the coinbase or its hash.
    const parentStart = real[0].length / 2 - 80;
    expect(() => assertHeaderWork(parseHeader(corrupt(real[0], parentStart + 40)))).toThrow('lacks proof of work');
    expect(() => assertHeaderWork(parseHeader(corrupt(real[0], parentStart + 78)))).toThrow('lacks proof of work');
  });

  it('rejects headers that do not follow one another', () => {
    expect(() => verifyHeaderChain([real[0], real[2]])).toThrow('do not form a chain');
    expect(() => verifyHeaderChain([real[1], real[0]])).toThrow('do not form a chain');
  });

  it('rejects a block that claims an easy target', () => {
    const header = parseHeader(real[0]);
    // Valid work for this block, but judged against a floor above its difficulty.
    expect(() => assertHeaderWork(header, 10000000)).toThrow('too little proof of work');
    // Declaring a trivial target in the header itself is refused outright.
    const easy = Buffer.from(real[0], 'hex');
    easy.writeUInt32LE(0x1e0fffff, 72);
    expect(() => assertHeaderWork(parseHeader(easy.toString('hex')))).toThrow('too little proof of work');
  });

  it('rejects truncated or foreign headers', () => {
    expect(() => parseHeader(real[0].slice(0, 100))).toThrow('Invalid block header');
    expect(() => parseHeader(real[0].slice(0, real[0].length - 2))).toThrow('Invalid block header');
    const foreign = Buffer.from(real[0], 'hex');
    foreign.writeInt32LE(0x00620102, 0); // another merge-mined chain's ID
    expect(() => parseHeader(foreign.toString('hex'))).toThrow('another chain');
  });

  it('converts compact targets', () => {
    expect(bitsToTarget(0x1e0ffff0).toString(16)).toBe('ffff0' + '0'.repeat(54));
    expect(targetDifficulty(bitsToTarget(0x1d00ffff))).toBe(1);
    expect(() => bitsToTarget(0x1e800000)).toThrow('Invalid');
  });
});
