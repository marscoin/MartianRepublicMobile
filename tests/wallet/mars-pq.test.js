const fs = require('fs');
const path = require('path');
const bitcoin = require('bitcoinjs-lib');
const bip39 = require('bip39');
const { Marscoin } = require('../../blue_modules/constants');
const slhdsa = require('../../blue_modules/mars-pq-slhdsa');
const pq = require('../../blue_modules/mars-pq');
const {
  getPQMigrationStatus,
  planPQMigrationSweep,
  buildPQMigrationBatches,
} = require('../../blue_modules/mars-pq-migration');
const { CIVIC_FEE_RESERVE } = require('../../blue_modules/civic-savings');
const { MarsElectrumWallet } = require('../../screen/wallets/mars-wallet');
const MARSConnection = require('../../blue_modules/MARSConnection');

jest.mock('../../class', () => ({ HDLegacyP2PKHWallet: class {} }));
jest.mock('../../class/wallets/abstract-hd-electrum-wallet', () => ({
  AbstractHDElectrumWallet: { defaultRBFSequence: 0xfffffffd },
}));
jest.mock('../../blue_modules/MARSConnection', () => ({
  getTxHex: jest.fn(),
  getTransactionsByAddress: jest.fn(),
  multiGetHistoryByAddress: jest.fn(),
  multiGetBalanceByAddress: jest.fn(),
  multiGetUtxoByAddress: jest.fn(),
  broadcastV2: jest.fn(),
  getVerifiedBlockheight: jest.fn(() => 0),
  estimateCurrentBlockheight: jest.fn(() => 3621000),
}));
jest.mock('../../class/rng', () => ({
  randomBytes: async size => require('crypto').randomBytes(size),
}));
jest.mock('../../loc', () => ({
  wallets: { import_passphrase: 'Passphrase' },
}));

const FIXTURES_DIR = path.join(__dirname, 'fixtures', 'pq');
const loadFixture = name => JSON.parse(fs.readFileSync(path.join(FIXTURES_DIR, name), 'utf8'));

// Public BIP39 test vector (never use for real funds)
const MNEMONIC = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const SAFE_TIP = pq.MAINNET_PQ_ACTIVATION_HEIGHT + pq.MAINNET_PQ_REORG_MARGIN; // 3,642,006

describe('SLH-DSA-SHA2-128s FIPS 205 ACVP compliance', () => {
  it('passes all 30/30 NIST ACVP vectors (keyGen, sigVer, sigGen)', () => {
    const raw = loadFixture('slh_dsa_sha2_128s_acvp.json');
    const cases = raw.filter(e => e && typeof e === 'object');
    expect(cases).toHaveLength(30);

    let keygenN = 0;
    let sigverN = 0;
    let siggenN = 0;

    for (const tc of cases) {
      if (tc.type === 'keyGen') {
        const { pk, sk } = slhdsa.keygenFromSeeds(
          Buffer.from(tc.skSeed, 'hex'),
          Buffer.from(tc.skPrf, 'hex'),
          Buffer.from(tc.pkSeed, 'hex'),
        );
        expect(pk.toString('hex').toUpperCase()).toBe(tc.pk.toUpperCase());
        expect(sk.toString('hex').toUpperCase()).toBe(tc.sk.toUpperCase());
        keygenN++;
      } else if (tc.type === 'sigVer') {
        const ok = slhdsa.verifyPureRaw(
          Buffer.from(tc.pk, 'hex'),
          Buffer.from(tc.message, 'hex'),
          Buffer.from(tc.signature, 'hex'),
          Buffer.from(tc.context || '', 'hex'),
        );
        expect(ok).toBe(tc.testPassed);
        sigverN++;
      } else if (tc.type === 'sigGen') {
        const addrnd = tc.additionalRandomness ? Buffer.from(tc.additionalRandomness, 'hex') : null;
        const sig = slhdsa.signPureRaw(
          Buffer.from(tc.sk, 'hex'),
          Buffer.from(tc.message, 'hex'),
          Buffer.from(tc.context || '', 'hex'),
          addrnd,
        );
        expect(sig.toString('hex').toUpperCase()).toBe(tc.signature.toUpperCase());
        expect(
          slhdsa.verifyPureRaw(
            Buffer.from(tc.pk, 'hex'),
            Buffer.from(tc.message, 'hex'),
            sig,
            Buffer.from(tc.context || '', 'hex'),
          ),
        ).toBe(true);
        siggenN++;
      }
    }

    expect(keygenN).toBe(10);
    expect(sigverN).toBe(14);
    expect(siggenN).toBe(6);
  }, 30000);

  it('enforces P2WPQH context separation, bit-flip rejection, and fail-closed param sets', () => {
    const { pk, sk } = slhdsa.keygenFromSeeds(Buffer.alloc(16, 1), Buffer.alloc(16, 2), Buffer.alloc(16, 3));
    const msg = Buffer.alloc(32, 0x42);
    const payload = slhdsa.signMessage(sk, msg);
    expect(payload.length).toBe(1 + slhdsa.SIG_SIZE);
    expect(payload[0]).toBe(slhdsa.PARAM_SET_SLH_DSA_SHA2_128S);
    expect(slhdsa.verifyMessage(pk, msg, payload)).toBe(true);

    const flipped = Buffer.from(payload);
    flipped[100] ^= 0x01;
    expect(slhdsa.verifyMessage(pk, msg, flipped)).toBe(false);
    expect(slhdsa.verifyMessage(pk, msg, payload, { context: Buffer.from('wrong-ctx') })).toBe(false);
    expect(slhdsa.verifyMessage(pk, msg, Buffer.concat([Buffer.from([0x00]), payload.subarray(1)]))).toBe(false);
    expect(() => slhdsa.signMessage(sk, msg, { paramSetId: 0x00 })).toThrow();
  });
});

describe('Marscoin PQ HD v1 & SignatureHashPQ consensus vectors', () => {
  it('matches all Marscoin Core pq_hd_vectors.json byte-for-byte', () => {
    const data = loadFixture('pq_hd_vectors.json');
    let total = 0;
    for (const vec of data.vectors) {
      const root = pq.PQHDNode.fromSeed(Buffer.from(vec.seed, 'hex'));
      expect(root.key.toString('hex')).toBe(vec.root.key);
      expect(root.chaincode.toString('hex')).toBe(vec.root.chaincode);
      expect(root.encode()).toBe(vec.root.encoded);
      expect(pq.PQHDNode.decode(vec.root.encoded).key.toString('hex')).toBe(vec.root.key);
      expect(root.nodeId().toString('hex')).toBe(vec.root.id);
      expect(root.encodeNodeId()).toBe(vec.root.id_encoded);
      expect(pq.decodePQNodeId(vec.root.id_encoded).toString('hex')).toBe(vec.root.id);

      for (const kv of vec.keys) {
        const leaf = root.derivePath(kv.path);
        expect(leaf.key.toString('hex')).toBe(kv.key);
        expect(leaf.chaincode.toString('hex')).toBe(kv.chaincode);
        const { skSeed, skPrf, pkSeed } = leaf.keygenSeeds(kv.parameter_set);
        expect(skSeed.toString('hex')).toBe(kv.sk_seed);
        expect(skPrf.toString('hex')).toBe(kv.sk_prf);
        expect(pkSeed.toString('hex')).toBe(kv.pk_seed);

        const coinType = pq.parsePQPath(kv.path)[0] & ~pq.HARDENED;
        const hrp = coinType === 107 ? 'mars' : 'mqt';
        const kp = leaf.deriveKeypair(kv.parameter_set, hrp);
        expect(kp.pk.toString('hex')).toBe(kv.pubkey);
        expect(kp.program.toString('hex')).toBe(kv.program);
        expect(kp.address).toBe(kv.address);
        expect(pq.marsAddressToOutputScript(kp.address, { bech32: hrp }).toString('hex')).toBe(`5220${kv.program}`);
        expect(pq.marsOutputScriptToAddress(Buffer.from(`5220${kv.program}`, 'hex'), { bech32: hrp })).toBe(kv.address);
        total++;
      }
    }
    expect(total).toBeGreaterThanOrEqual(9);

    // BIP39 vector 3 cross-check
    const seed3 = bip39.mnemonicToSeedSync(MNEMONIC, 'TREZOR');
    expect(seed3.toString('hex')).toBe(data.vectors[2].seed);

    // Unhardened derivation rejected
    const root = pq.PQHDNode.fromSeed(Buffer.alloc(16, 7));
    expect(() => root.deriveChild(0)).toThrow();
    expect(() => pq.parsePQPath('m/107h/0/0h/0h')).toThrow();
  });

  it('matches all 13/13 Marscoin Core p2wpqh_sighash_vectors.json', () => {
    const data = loadFixture('p2wpqh_sighash_vectors.json');
    expect(data.vectors).toHaveLength(13);
    const tx = bitcoin.Transaction.fromHex(data.tx);
    const spent = data.spent_outputs.map(so => ({
      value: so.amount,
      script: Buffer.from(so.scriptPubKey, 'hex'),
    }));
    for (const v of data.vectors) {
      const pk = Buffer.from(v.pubkey, 'hex');
      if (v.sighash === null) {
        expect(() =>
          pq.signatureHashPQ(tx, v.input_index, spent, pk, {
            paramSetId: v.param_set_id,
            hashType: v.hash_type,
          }),
        ).toThrow();
      } else {
        const got = pq.signatureHashPQ(tx, v.input_index, spent, pk, {
          paramSetId: v.param_set_id,
          hashType: v.hash_type,
        });
        expect(got.toString('hex')).toBe(v.sighash);
      }
    }
  });

  it('builds canonical 103-byte MRC v1 anti-squatting rescue commitment scripts', () => {
    const secret = Buffer.concat([Buffer.from([0x02]), Buffer.alloc(32, 0x11)]);
    const root = Buffer.alloc(32, 0x22);
    const aid = pq.computeRescueAid(pq.RESCUE_SECRET_KEY, secret);
    const sdp = pq.computeRescueSdp(pq.RESCUE_SECRET_KEY, secret, root);
    const spk = pq.buildRescueCommitmentScript(aid, sdp, root);
    expect(spk.length).toBe(103);
    expect(spk.subarray(0, 7)).toEqual(Buffer.from([0x6a, 0x4c, 0x64, 0x4d, 0x52, 0x43, 0x01]));
    expect(spk.subarray(7, 39)).toEqual(aid);
    expect(spk.subarray(39, 71)).toEqual(sdp);
    expect(spk.subarray(71, 103)).toEqual(root);
  });
});

describe('MarsElectrumWallet PQ activation guards, P2WPQH spend, and batched migration', () => {
  beforeEach(() => {
    MARSConnection.getVerifiedBlockheight.mockReturnValue(0);
    MARSConnection.getTxHex.mockReset();
  });

  function makeWallet({ civic = false } = {}) {
    const w = new MarsElectrumWallet();
    w.setSecret(MNEMONIC);
    w.passphrase = 'TREZOR';
    if (civic) w.setCivic();
    return w;
  }

  function makeFundingTxHex(address, value) {
    const tx = new bitcoin.Transaction();
    tx.addInput(Buffer.alloc(32, 0x11), 0);
    tx.addOutput(pq.marsAddressToOutputScript(address, Marscoin.mainnet), value);
    return { hex: tx.toHex(), txid: tx.getId() };
  }

  it('locks mainnet activation to 3,642,000 (+6 block safety margin) and fails closed pre-activation', async () => {
    expect(pq.MAINNET_PQ_ACTIVATION_HEIGHT).toBe(3642000);
    expect(pq.MAINNET_PQ_REORG_MARGIN).toBe(6);
    expect(pq.isPQWalletSafe(0)).toBe(false);
    expect(pq.isPQWalletSafe(3641999)).toBe(false);
    expect(pq.isPQWalletSafe(3642004)).toBe(false);
    expect(pq.isPQWalletSafe(3642005)).toBe(true);

    const wallet = makeWallet();
    const legAddr = wallet._getExternalAddressByIndex(0);
    const legChg = wallet._getInternalAddressByIndex(0);
    const samplePQ = 'mars1zdu4vwpa02v7ca86ksqwq3tdhedjvlex77ldcwfawttuqjprn4kcs7jgkrp';

    expect(wallet.isAddressValid(samplePQ)).toBe(true);
    expect(wallet.isAddressValid('mars1zdu4vwpa02v7ca86ksqwq3tdhedjvlex77ldcwfawttuqjprn4kcs7jgkrq')).toBe(false);
    expect(wallet.isPQActive()).toBe(false);

    await expect(wallet.getNewPQAddressAsync()).rejects.toThrow(/3,642,000/);

    const funded = makeFundingTxHex(legAddr, 500000000);
    MARSConnection.getTxHex.mockResolvedValue(funded.hex);
    const legUtxo = [{ txId: funded.txid, vout: 0, address: legAddr, value: 500000000 }];

    // Audit M2 parity: sending to mars1z... before activation MUST fail closed
    await expect(
      wallet.createTransaction(legUtxo, [{ address: samplePQ, value: 100000000 }], 10, legChg),
    ).rejects.toThrow(/3,642,000/);

    // Migration planner also fails closed pre-activation
    await expect(
      planPQMigrationSweep({ wallet, utxos: legUtxo, feeRate: 10, tipHeight: 3642000 }),
    ).rejects.toThrow(/3,642,000/);
  });

  it('derives mars1z... receive/change, enforces mandatory PQ change, and signs valid SLH-DSA spend', async () => {
    MARSConnection.getVerifiedBlockheight.mockReturnValue(SAFE_TIP);
    const wallet = makeWallet();
    expect(wallet.isPQActive()).toBe(true);

    const pqRecv = await wallet.getNewPQAddressAsync({ forChange: false });
    const pqChg = await wallet.getPQChangeAddressAsync();
    expect(pqRecv.startsWith('mars1z')).toBe(true);
    expect(pqChg.startsWith('mars1z')).toBe(true);
    expect(pqRecv).not.toBe(pqChg);
    expect(wallet.weOwnAddress(pqRecv)).toBe(true);
    expect(wallet.weOwnAddress(pqChg)).toBe(true);

    // Zero PQ private keys persisted in wallet metadata
    const serialized = JSON.stringify(wallet._pq_addresses);
    expect(serialized).not.toContain('sk');
    expect(wallet._pq_addresses[pqRecv].pubkey).toHaveLength(64);

    // Matches Core pq_hd_vectors.json vector 3 (abandon...about + TREZOR, m/107h/0h/0h/0h)
    const hdVectors = loadFixture('pq_hd_vectors.json');
    expect(pqRecv).toBe(hdVectors.vectors[2].keys[0].address);

    const pqUtxo = [{ txId: 'aa'.repeat(32), vout: 0, address: pqRecv, value: 1000000000, isPQ: true }];
    const legDest = wallet._getExternalAddressByIndex(0);
    const legChg = wallet._getInternalAddressByIndex(0);

    // Mandatory PQ change: legacy change address MUST be refused when spending P2WPQH
    await expect(
      wallet.createTransaction(pqUtxo, [{ address: legDest, value: 100000000 }], 10, legChg),
    ).rejects.toThrow(/quantum-safe.*change/i);

    // Valid P2WPQH spend with PQ change produces v2 SegWit tx with verified SLH-DSA-SHA2-128s witness
    const { tx, fee } = await wallet.createTransaction(pqUtxo, [{ address: legDest, value: 100000000 }], 10, pqChg);
    expect(tx.version).toBe(2);
    expect(tx.hasWitnesses()).toBe(true);
    expect(tx.weight()).toBeGreaterThan(8000);
    expect(tx.weight()).toBeLessThan(8600);
    expect(fee).toBeGreaterThanOrEqual(Math.ceil(tx.virtualSize() * 10) - 50);

    // Verify change output goes to pqChg
    const outAddrs = tx.outs.map(o => pq.marsOutputScriptToAddress(o.script, Marscoin.mainnet));
    expect(outAddrs).toEqual([legDest, pqChg]);

    // Independently verify the SLH-DSA witness stack & SignatureHashPQ
    const wit = tx.ins[0].witness;
    expect(wit).toHaveLength(3);
    expect(wit[0].length).toBe(pq.P2WPQH_SIG_PAYLOAD_DEFAULT_LEN);
    expect(wit[1]).toEqual(Buffer.from([pq.PARAM_SET_SLH_DSA_SHA2_128S]));
    expect(wit[2].length).toBe(32);

    const spent = [{ value: 1000000000, script: pq.marsAddressToOutputScript(pqRecv, Marscoin.mainnet) }];
    const digest = pq.signatureHashPQ(tx, 0, spent, wit[2]);
    expect(slhdsa.verifyMessage(wit[2], digest, wit[0])).toBe(true);
  }, 15000);

  it('plans and builds batched civic-safe legacy-to-mars1z migration sweeps', async () => {
    MARSConnection.getVerifiedBlockheight.mockReturnValue(SAFE_TIP);
    const wallet = makeWallet({ civic: true });

    const civicAddr = wallet._getExternalAddressByIndex(0);
    const addr1 = wallet._getExternalAddressByIndex(1);
    const addr2 = wallet._getExternalAddressByIndex(2);
    const dustAddr = wallet._getExternalAddressByIndex(3);

    const f0 = makeFundingTxHex(civicAddr, 500000000);
    const f1 = makeFundingTxHex(addr1, 300000000);
    const f2 = makeFundingTxHex(addr2, 200000000);
    const fDust = makeFundingTxHex(dustAddr, 5000); // uneconomical at 100 sat/vB

    const hexByTxid = { [f0.txid]: f0.hex, [f1.txid]: f1.hex, [f2.txid]: f2.hex, [fDust.txid]: fDust.hex };
    MARSConnection.getTxHex.mockImplementation(async id => hexByTxid[id]);

    const utxos = [
      { txId: f0.txid, vout: 0, address: civicAddr, value: 500000000 },
      { txId: f1.txid, vout: 0, address: addr1, value: 300000000 },
      { txId: f2.txid, vout: 0, address: addr2, value: 200000000 },
      { txId: fDust.txid, vout: 0, address: dustAddr, value: 5000 },
    ];

    const status = getPQMigrationStatus({ wallet, tipHeight: SAFE_TIP, utxos });
    expect(status.migrationEnabled).toBe(true);
    expect(status.phase).toBe('active');
    expect(status.legacyExposedUtxoCount).toBe(1); // civic index 0
    expect(status.legacyHashedUtxoCount).toBe(3);

    // exposed_first covers ONLY the exposed civic UTXO
    const expPlan = await planPQMigrationSweep({
      wallet,
      utxos,
      feeRate: 100,
      tipHeight: SAFE_TIP,
      mode: 'exposed_first',
      keepCivicReserve: true,
    });
    expect(expPlan.batches).toHaveLength(1);
    expect(expPlan.batches[0].exposureClass).toBe('exposed');
    expect(expPlan.batches[0].coins[0].address).toBe(civicAddr);

    // Small maxTxWeight=2000 in mode='all' forces multi-batch sweep (exposed coin first) with distinct fresh mars1z... per batch
    const plan = await planPQMigrationSweep({
      wallet,
      utxos,
      feeRate: 100,
      tipHeight: SAFE_TIP,
      mode: 'all',
      maxTxWeight: 2000,
      keepCivicReserve: true,
    });
    expect(plan.skippedDustInputs).toBe(1);
    expect(plan.batches.length).toBeGreaterThanOrEqual(2);
    expect(plan.totalCivicReservedSats).toBe(CIVIC_FEE_RESERVE);
    expect(plan.batches[0].coins[0].address).toBe(civicAddr);
    expect(plan.batches[0].exposureClass).toBe('mixed');

    const dests = plan.batches.map(b => b.destination);
    expect(new Set(dests).size).toBe(dests.length);
    dests.forEach(d => expect(d.startsWith('mars1z')).toBe(true));

    const built = await buildPQMigrationBatches({ wallet, plan });
    expect(built).toHaveLength(plan.batches.length);
    for (const item of built) {
      const decoded = bitcoin.Transaction.fromHex(item.txHex);
      expect(decoded.version).toBe(2);
      expect(item.weight).toBeLessThanOrEqual(2000);
      expect(item.outputValueSats).toBeGreaterThan(0);
    }
    expect(built[0].civicReserveSats).toBe(CIVIC_FEE_RESERVE);
  });
});
