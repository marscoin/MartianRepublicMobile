/**
 * Batched legacy-to-P2WPQH (mars1z...) quantum migration planner & executor for MarsWallet.
 *
 * Parity with Marscoin Core (WO-017) and Electrum-Mars (WO-028):
 *   - Fails closed until verified tip height reaches H_pq + 6-block reorg margin (3,642,006 on mainnet)
 *   - Classifies UTXOs into: quantum-safe P2WPQH, exposed legacy (civic index 0 or reused), and hashed legacy
 *   - Preserves 0.01 MARS civic fee reserve on civic wallets (WO-003) so citizenship identity stays usable
 *   - Auto-batches legacy inputs strictly under MAX_STANDARD_TX_WEIGHT (400,000 WU)
 *   - Allocates a fresh unused mars1z... address per migration batch
 */

const bitcoin = require('bitcoinjs-lib');
const { Marscoin } = require('./constants');
const { CIVIC_FEE_RESERVE, DUST_LIMIT, civicAddressOf } = require('./civic-savings');
const pq = require('./mars-pq');

const BASE_MIGRATION_OVERHEAD_WU = 512;
const LEGACY_P2PKH_INPUT_WEIGHT_WU = 148 * 4 + 8; // 600 WU conservative DER margin
const MAX_MIGRATION_FEE_RATE = 100000; // 1 MARS/kvB safety ceiling

function collectSpentLegacyAddresses(wallet) {
  const spent = new Set();
  if (wallet && wallet.civic && typeof wallet._getExternalAddressByIndex === 'function') {
    spent.add(civicAddressOf(wallet));
  }
  const txs = typeof wallet?.getTransactions === 'function' ? wallet.getTransactions() : [];
  for (const tx of txs || []) {
    for (const inp of tx?.inputs || tx?.vin || []) {
      const addr = inp?.address || inp?.addr || (Array.isArray(inp?.addresses) && inp.addresses[0]);
      if (addr) spent.add(addr);
    }
  }
  return spent;
}

function classifyUtxoExposure(utxo, spentAddresses) {
  const addr = utxo?.address || '';
  if (pq.isP2WPQHAddress(addr)) return 'pq';
  if (addr && spentAddresses.has(addr)) return 'legacy_exposed';
  return 'legacy_hashed';
}

function getPQMigrationStatus({
  wallet,
  tipHeight = 0,
  utxos = null,
  activationHeight = pq.MAINNET_PQ_ACTIVATION_HEIGHT,
  reorgMargin = pq.MAINNET_PQ_REORG_MARGIN,
} = {}) {
  const enabled = pq.isPQWalletSafe(tipHeight, { activationHeight, reorgMargin });
  const coins = Array.isArray(utxos) ? utxos : typeof wallet?.getUtxo === 'function' ? wallet.getUtxo() : [];
  const spent = collectSpentLegacyAddresses(wallet);

  let pqSats = 0;
  let pqCount = 0;
  let exposedSats = 0;
  let exposedCount = 0;
  let hashedSats = 0;
  let hashedCount = 0;

  for (const coin of coins) {
    const val = Number(coin?.value) || 0;
    if (val <= 0) continue;
    const cls = classifyUtxoExposure(coin, spent);
    if (cls === 'pq') {
      pqSats += val;
      pqCount++;
    } else if (cls === 'legacy_exposed') {
      exposedSats += val;
      exposedCount++;
    } else {
      hashedSats += val;
      hashedCount++;
    }
  }

  const remainingLegacySats = exposedSats + hashedSats;
  let phase = 'active';
  if (!enabled) phase = 'inactive';
  else if (remainingLegacySats === 0) phase = 'migrated';

  const safeTarget = activationHeight > 0 ? activationHeight + Math.max(0, reorgMargin) : 0;
  const blocksUntilActivation = safeTarget > 0 ? Math.max(0, safeTarget - (Math.max(0, tipHeight) + 1)) : null;

  return {
    migrationEnabled: enabled,
    phase,
    tipHeight,
    activationHeight,
    reorgMargin,
    blocksUntilActivation,
    exposureIsLowerBound: true,
    pqBalanceSats: pqSats,
    pqUtxoCount: pqCount,
    legacyExposedBalanceSats: exposedSats,
    legacyExposedUtxoCount: exposedCount,
    legacyHashedBalanceSats: hashedSats,
    legacyHashedUtxoCount: hashedCount,
    remainingLegacyBalanceSats: remainingLegacySats,
  };
}

/**
 * Plan batched legacy-to-P2WPQH (mars1z...) sweep transactions.
 */
async function planPQMigrationSweep({
  wallet,
  utxos,
  feeRate,
  tipHeight,
  mode = 'all',
  maxTxWeight = pq.MAX_STANDARD_TX_WEIGHT,
  keepCivicReserve = true,
  activationHeight = pq.MAINNET_PQ_ACTIVATION_HEIGHT,
  reorgMargin = pq.MAINNET_PQ_REORG_MARGIN,
} = {}) {
  if (!wallet) throw new Error('Wallet is required.');
  if (!['exposed_first', 'all', 'hashed_only'].includes(mode)) {
    throw new Error(`Invalid migration mode: ${mode}`);
  }
  if (!pq.isPQWalletSafe(tipHeight, { activationHeight, reorgMargin })) {
    throw new Error(
      `Post-quantum migration unlocks after block ${activationHeight.toLocaleString()} (+${reorgMargin} block safety margin).`,
    );
  }
  if (!Number.isFinite(feeRate) || feeRate < 1 || feeRate > MAX_MIGRATION_FEE_RATE) {
    throw new Error('Enter a valid fee rate in zubrins per vByte.');
  }
  if (maxTxWeight < 2000 || maxTxWeight > pq.MAX_STANDARD_TX_WEIGHT) {
    throw new Error(`maxTxWeight must be between 2000 and ${pq.MAX_STANDARD_TX_WEIGHT} WU.`);
  }

  const rate = Math.ceil(feeRate);
  const feeForWeight = wu => Math.max(1, Math.ceil((Math.ceil(wu / 4) * rate)));
  const pqDust = pq.p2wpqhEconomicDustSats(rate * 1000);
  const spent = collectSpentLegacyAddresses(wallet);
  const civicAddr = wallet.civic ? civicAddressOf(wallet) : null;
  let civicReservePending = Boolean(wallet.civic && keepCivicReserve);

  const exposed = [];
  const hashed = [];
  let skippedDust = 0;

  for (const coin of utxos || []) {
    if (!coin || !Number.isSafeInteger(coin.value) || coin.value <= 0) continue;
    const cls = classifyUtxoExposure(coin, spent);
    if (cls === 'pq') continue;
    const isExp = cls === 'legacy_exposed';
    if ((mode === 'exposed_first' && !isExp) || (mode === 'hashed_only' && isExp)) continue;
    if (coin.value <= feeForWeight(LEGACY_P2PKH_INPUT_WEIGHT_WU)) {
      skippedDust++;
      continue;
    }
    if (isExp) exposed.push(coin);
    else hashed.push(coin);
  }

  const cmp = (a, b) => b.value - a.value || `${a.txId || a.txid}:${a.vout}`.localeCompare(`${b.txId || b.txid}:${b.vout}`);
  exposed.sort(cmp);
  hashed.sort(cmp);

  const ordered = mode === 'exposed_first' ? exposed : mode === 'hashed_only' ? hashed : [...exposed, ...hashed];
  if (!ordered.length) {
    throw new Error('No eligible legacy coins to migrate.');
  }

  const rawBatches = [];
  let cur = [];
  let curWeight = BASE_MIGRATION_OVERHEAD_WU;
  for (const coin of ordered) {
    if (cur.length > 0 && curWeight + LEGACY_P2PKH_INPUT_WEIGHT_WU > maxTxWeight) {
      rawBatches.push(cur);
      cur = [];
      curWeight = BASE_MIGRATION_OVERHEAD_WU;
    }
    cur.push(coin);
    curWeight += LEGACY_P2PKH_INPUT_WEIGHT_WU;
  }
  if (cur.length > 0) rawBatches.push(cur);

  const batches = [];
  let totalInputs = 0;
  let totalInputSats = 0;
  let totalFeeSats = 0;
  let totalOutputSats = 0;
  let totalCivicReservedSats = 0;

  for (let bIdx = 0; bIdx < rawBatches.length; bIdx++) {
    const coins = rawBatches[bIdx];
    const hasCivicCoin = civicReservePending && coins.some(c => c.address === civicAddr);
    const reserve = hasCivicCoin ? CIVIC_FEE_RESERVE : 0;
    const extraOutWU = reserve > 0 ? 34 * 4 : 0;
    const estWeight = BASE_MIGRATION_OVERHEAD_WU + extraOutWU + coins.length * LEGACY_P2PKH_INPUT_WEIGHT_WU;
    const totalIn = coins.reduce((s, c) => s + c.value, 0);
    const estFee = feeForWeight(estWeight);
    const outVal = totalIn - estFee - reserve;

    if (outVal <= Math.max(DUST_LIMIT, pqDust)) {
      skippedDust += coins.length;
      continue;
    }

    const destination = await wallet.getNewPQAddressAsync({ forChange: false, tipHeight });
    if (hasCivicCoin) {
      civicReservePending = false;
      totalCivicReservedSats += reserve;
    }

    const hasExp = coins.some(c => classifyUtxoExposure(c, spent) === 'legacy_exposed');
    const hasHash = coins.some(c => classifyUtxoExposure(c, spent) === 'legacy_hashed');
    const exposureClass = hasExp && hasHash ? 'mixed' : hasExp ? 'exposed' : 'hashed';

    batches.push({
      index: batches.length,
      exposureClass,
      coins,
      destination,
      civicReserveAddress: reserve > 0 ? civicAddr : null,
      civicReserveSats: reserve,
      inputValueSats: totalIn,
      estimatedWeight: estWeight,
      estimatedFeeSats: estFee,
      outputValueSats: outVal,
    });
    totalInputs += coins.length;
    totalInputSats += totalIn;
    totalFeeSats += estFee;
    totalOutputSats += outVal;
  }

  if (!batches.length) {
    throw new Error('Remaining legacy balance is too small to cover quantum-safe migration fees.');
  }

  return {
    mode,
    feeRate: rate,
    maxTxWeight,
    tipHeight,
    batches,
    skippedDustInputs: skippedDust,
    totalInputs,
    totalInputSats,
    totalFeeSats,
    totalOutputSats,
    totalCivicReservedSats,
  };
}

/**
 * Sign and verify all planned legacy-to-mars1z... migration batches (does not broadcast).
 */
async function buildPQMigrationBatches({ wallet, plan }) {
  if (!wallet || !plan || !Array.isArray(plan.batches) || !plan.batches.length) {
    throw new Error('A non-empty quantum migration plan is required.');
  }
  // Ensure wallet also has at least 1 PQ change address ready for future spends
  await wallet.getPQChangeAddressAsync({ tipHeight: plan.tipHeight });

  const built = [];
  for (const batch of plan.batches) {
    const targets = [];
    if (batch.civicReserveSats > 0 && batch.civicReserveAddress) {
      targets.push({ address: batch.civicReserveAddress, value: batch.civicReserveSats });
    }
    targets.push({ address: batch.destination, value: batch.outputValueSats });

    const { tx, fee } = await wallet.createTransaction(
      batch.coins,
      targets,
      plan.feeRate,
      batch.destination,
      0xfffffffd,
      false,
      undefined,
      null,
      { tipHeight: plan.tipHeight, exactSweep: true },
    );

    const txHex = tx.toHex();
    const decoded = bitcoin.Transaction.fromHex(txHex);
    let pqOutTotal = 0;
    let reserveOutTotal = 0;
    for (const out of decoded.outs) {
      const addr = pq.marsOutputScriptToAddress(out.script, Marscoin.mainnet);
      if (addr === batch.destination) pqOutTotal += out.value;
      else if (batch.civicReserveAddress && addr === batch.civicReserveAddress) reserveOutTotal += out.value;
      else throw new Error(`Unexpected output address in PQ migration batch: ${addr}`);
    }
    if (pqOutTotal <= 0 || reserveOutTotal !== batch.civicReserveSats) {
      throw new Error('Signed PQ migration transaction amounts did not reconcile.');
    }
    const actualWeight = decoded.weight();
    if (actualWeight > plan.maxTxWeight) {
      throw new Error(`Signed migration batch weight (${actualWeight} WU) exceeds ${plan.maxTxWeight} WU limit.`);
    }

    built.push({
      index: batch.index,
      txHex,
      txid: decoded.getId(),
      destination: batch.destination,
      outputValueSats: pqOutTotal,
      civicReserveSats: reserveOutTotal,
      fee,
      weight: actualWeight,
    });
  }
  return built;
}

module.exports = {
  BASE_MIGRATION_OVERHEAD_WU,
  LEGACY_P2PKH_INPUT_WEIGHT_WU,
  collectSpentLegacyAddresses,
  classifyUtxoExposure,
  getPQMigrationStatus,
  planPQMigrationSweep,
  buildPQMigrationBatches,
};
