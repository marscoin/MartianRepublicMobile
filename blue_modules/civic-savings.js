// Decouple Marscoin savings and change off the pinned civic identity address
// (m/44'/2'/0'/0/0), retaining only tiny fee dust there for future on-chain
// civic signatures (WO-003 / MQ-50b).
import * as bitcoin from 'bitcoinjs-lib';
import { Marscoin } from './constants';

const NETWORK = Marscoin.mainnet;

export const DUST_LIMIT = 546; // zubrins
// 0.01 MARS kept on external(0) so subsequent civic OP_RETURN signatures can
// still spend a coin belonging to the civic identity without stranding it.
export const CIVIC_FEE_RESERVE = 1000000;
export const MAX_SWEEP_INPUTS = 100;

export const civicAddressOf = wallet => wallet._getExternalAddressByIndex(0);

/**
 * Decide output targets and change destination for a civic OP_RETURN record.
 *
 * When the civic address holds more than `reserve` plus fee and dust, retain
 * only `reserve` on `civicAddress` and route excess change to a fresh unused
 * internal HD address (m/44'/2'/0'/1/i). When the balance is already tiny
 * fee dust (or the wallet lacks HD change derivation), keep the dust on
 * `civicAddress` so the citizen can still pay the next civic fee.
 */
export async function resolveCivicRecordOutputs({ wallet, utxos, civicAddress, feeRate, reserve = CIVIC_FEE_RESERVE }) {
  const total = (utxos || []).reduce((sum, input) => sum + (Number(input?.value) || 0), 0);
  // Conservative 1-in/2-out/OP_RETURN fee floor so we only split when excess is above dust.
  const estimatedSplitFee = Math.ceil((Math.max(1, (utxos || []).length) * 148 + 34 * 2 + 95) * Math.max(1, feeRate));
  const shouldSplitToChange =
    total > reserve + estimatedSplitFee + DUST_LIMIT &&
    typeof wallet?.getChangeAddressAsync === 'function';

  if (shouldSplitToChange) {
    const freshChange = await wallet.getChangeAddressAsync();
    if (freshChange && freshChange !== civicAddress) {
      return {
        targets: [{ address: civicAddress, value: reserve }],
        changeAddress: freshChange,
        splitToInternalChange: true,
      };
    }
  }

  return {
    targets: [{ address: civicAddress }],
    changeAddress: civicAddress,
    splitToInternalChange: false,
  };
}

/**
 * Plan a one-click sweep moving excess balance off the exposed civic identity
 * address (m/44'/2'/0'/0/0) to a fresh unused P2PKH address (`destination`),
 * leaving `keepReserve` zubrins of fee dust on the civic address.
 */
export function planCivicSavingsSweep({ wallet, utxos, destination, feeRate, keepReserve = CIVIC_FEE_RESERVE }) {
  if (!wallet) throw new Error('Wallet is required.');
  if (!Number.isFinite(feeRate) || feeRate < 1) throw new Error('Enter a valid fee rate in zubrins per byte.');
  if (!Number.isSafeInteger(keepReserve) || keepReserve < 0) throw new Error('Invalid fee reserve amount.');
  const civicAddress = civicAddressOf(wallet);
  if (!wallet.isAddressValid(destination)) throw new Error('A valid Marscoin destination address is required.');
  if (destination === civicAddress) {
    throw new Error('Destination must be a fresh address distinct from the exposed civic identity address.');
  }
  const rate = Math.ceil(feeRate);
  const civicCoins = (utxos || [])
    .filter(coin => coin && coin.address === civicAddress)
    .slice()
    .sort((a, b) => b.value - a.value)
    .slice(0, MAX_SWEEP_INPUTS);

  if (!civicCoins.length) {
    throw new Error('No spendable coins found on the civic identity address.');
  }
  for (const coin of civicCoins) {
    if (!Number.isSafeInteger(coin.value) || coin.value <= 0) {
      throw new Error('Refresh the wallet before sweeping civic savings.');
    }
  }

  const total = civicCoins.reduce((sum, coin) => sum + coin.value, 0);
  const targets = keepReserve > DUST_LIMIT ? [{ address: civicAddress, value: keepReserve }, { address: destination }] : [{ address: destination }];
  let selection;
  try {
    selection = wallet.coinselect(civicCoins, targets, rate, destination);
  } catch (_) {
    throw new Error('Civic address balance is already at or below the fee dust reserve.');
  }

  const { inputs, outputs, fee } = selection;
  let swept = 0;
  let kept = 0;
  for (const out of outputs) {
    const outAddr = out.address || destination;
    if (outAddr === destination) swept += out.value;
    else if (outAddr === civicAddress) kept += out.value;
  }
  if (swept <= DUST_LIMIT) {
    throw new Error('Civic address balance is already at or below the fee dust reserve.');
  }
  if (inputs.reduce((s, c) => s + c.value, 0) - swept - kept !== fee) {
    throw new Error('Civic savings sweep totals did not reconcile.');
  }

  return {
    civicAddress,
    destination,
    coins: inputs,
    targets,
    total,
    swept,
    kept,
    fee,
    feeRate: rate,
  };
}

/**
 * Sign and verify a planned civic savings sweep transaction (does not broadcast).
 */
export async function buildCivicSavingsSweep({ wallet, plan }) {
  const { tx, fee } = await wallet.createTransaction(
    plan.coins,
    plan.targets,
    plan.feeRate,
    plan.destination,
    0xffffffff,
  );
  const txHex = tx.toHex();
  const decoded = bitcoin.Transaction.fromHex(txHex);
  let swept = 0;
  let kept = 0;
  for (const out of decoded.outs) {
    const addr = bitcoin.address.fromOutputScript(out.script, NETWORK);
    if (addr === plan.destination) swept += out.value;
    else if (addr === plan.civicAddress) kept += out.value;
    else throw new Error('Unexpected output address in civic savings sweep.');
  }
  if (swept !== plan.swept || kept !== plan.kept) {
    throw new Error('Signed civic savings sweep did not match the planned amounts.');
  }
  return {
    txHex,
    txid: decoded.getId(),
    fee,
    swept,
    kept,
    civicAddress: plan.civicAddress,
    destination: plan.destination,
  };
}
