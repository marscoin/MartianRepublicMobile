import * as bitcoin from 'bitcoinjs-lib';
import { Marscoin } from '../../blue_modules/constants';
import { MarsElectrumWallet } from '../../screen/wallets/mars-wallet';
import * as MARSConnection from '../../blue_modules/MARSConnection';
import {
  CIVIC_FEE_RESERVE,
  buildCivicSavingsSweep,
  planCivicSavingsSweep,
  resolveCivicRecordOutputs,
} from '../../blue_modules/civic-savings';

jest.mock('../../class', () => ({ HDLegacyP2PKHWallet: class {} }));
jest.mock('../../class/wallets/abstract-hd-electrum-wallet', () => ({
  AbstractHDElectrumWallet: { defaultRBFSequence: 0xfffffffd },
}));
jest.mock('../../blue_modules/MARSConnection', () => ({
  getTxHex: jest.fn(),
  getTransactionsByAddress: jest.fn(),
}));
jest.mock('../../class/rng', () => ({
  randomBytes: async size => require('crypto').randomBytes(size),
}));

const MNEMONIC = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const NETWORK = Marscoin.mainnet;

function makeCivicWallet(value = 500000000) {
  const wallet = new MarsElectrumWallet();
  wallet.setSecret(MNEMONIC);
  wallet.setCivic();
  const civicAddr = wallet._getExternalAddressByIndex(0);
  const funding = new bitcoin.Transaction();
  funding.addInput(Buffer.alloc(32, 9), 0);
  funding.addOutput(bitcoin.address.toOutputScript(civicAddr, NETWORK), value);
  MARSConnection.getTxHex.mockResolvedValue(funding.toHex());
  const utxo = { txId: funding.getId(), vout: 0, value, address: civicAddr };
  return { wallet, civicAddr, utxo };
}

describe('Civic savings and change decoupling (WO-003)', () => {
  beforeEach(() => {
    MARSConnection.getTransactionsByAddress.mockReset();
    MARSConnection.getTxHex.mockReset();
  });

  it('routes excess civic record change to distinct internal HD addresses while retaining fee dust', async () => {
    const { wallet, civicAddr, utxo } = makeCivicWallet(500000000);
    MARSConnection.getTransactionsByAddress.mockResolvedValue([]);

    const first = await resolveCivicRecordOutputs({ wallet, utxos: [utxo], civicAddress: civicAddr, feeRate: 3 });
    expect(first.splitToInternalChange).toBe(true);
    expect(first.targets).toEqual([{ address: civicAddr, value: CIVIC_FEE_RESERVE }]);
    expect(first.changeAddress).toBe(wallet._getInternalAddressByIndex(0));

    const second = await resolveCivicRecordOutputs({ wallet, utxos: [utxo], civicAddress: civicAddr, feeRate: 3 });
    expect(second.changeAddress).toBe(wallet._getInternalAddressByIndex(1));
    expect(second.changeAddress).not.toBe(first.changeAddress);
  });

  it('keeps tiny dust-only civic balances on index 0 without failing', async () => {
    const { wallet, civicAddr, utxo } = makeCivicWallet(500000);
    const res = await resolveCivicRecordOutputs({ wallet, utxos: [utxo], civicAddress: civicAddr, feeRate: 3 });
    expect(res.splitToInternalChange).toBe(false);
    expect(res.changeAddress).toBe(civicAddr);
    expect(res.targets).toEqual([{ address: civicAddr }]);
  });

  it('plans, signs, and verifies a one-click sweep off the exposed civic address', async () => {
    const { wallet, civicAddr, utxo } = makeCivicWallet(500000000);
    const destination = wallet._getExternalAddressByIndex(1);

    const plan = planCivicSavingsSweep({ wallet, utxos: [utxo], destination, feeRate: 3 });
    expect(plan.kept).toBe(CIVIC_FEE_RESERVE);
    expect(plan.swept + plan.kept + plan.fee).toBe(500000000);
    expect(plan.swept).toBeGreaterThan(498000000);

    const built = await buildCivicSavingsSweep({ wallet, plan });
    expect(built.swept).toBe(plan.swept);
    expect(built.kept).toBe(CIVIC_FEE_RESERVE);
    const decoded = bitcoin.Transaction.fromHex(built.txHex);
    expect(decoded.getId()).toBe(built.txid);
    const outs = decoded.outs.map(o => ({
      address: bitcoin.address.fromOutputScript(o.script, NETWORK),
      value: o.value,
    }));
    expect(outs).toContainEqual({ address: civicAddr, value: CIVIC_FEE_RESERVE });
    expect(outs).toContainEqual({ address: destination, value: plan.swept });
  });

  it('refuses sweeping back to the exposed civic address or when only fee dust remains', () => {
    const { wallet, civicAddr, utxo } = makeCivicWallet(500000000);
    expect(() => planCivicSavingsSweep({ wallet, utxos: [utxo], destination: civicAddr, feeRate: 3 })).toThrow(/distinct/i);

    const small = makeCivicWallet(CIVIC_FEE_RESERVE);
    expect(() =>
      planCivicSavingsSweep({
        wallet: small.wallet,
        utxos: [small.utxo],
        destination: small.wallet._getExternalAddressByIndex(1),
        feeRate: 3,
      }),
    ).toThrow(/at or below/i);
  });

  it('never returns civic index 0 from getSavingsReceiveAddressAsync on a civic wallet', async () => {
    const { wallet, civicAddr } = makeCivicWallet();
    MARSConnection.getTransactionsByAddress.mockResolvedValueOnce([{ tx_hash: 'used1' }]).mockResolvedValueOnce([]);
    const receiveAddr = await wallet.getSavingsReceiveAddressAsync();
    expect(receiveAddr).not.toBe(civicAddr);
    expect(receiveAddr).toBe(wallet._getExternalAddressByIndex(2));
    // Civic identity accessor remains pinned to index 0.
    expect(wallet.getAddress()).toBe(civicAddr);
  });

  it('wires the one-click sweep button into WalletDetails for civic wallets', () => {
    const fs = require('fs');
    const path = require('path');
    const src = fs.readFileSync(path.join(__dirname, '../../screen/wallets/details.js'), 'utf8');
    expect(src).toContain('testID="SweepCivicSavings"');
    expect(src).toContain('Move balance off exposed civic address');
    expect(src).toContain('planCivicSavingsSweep');
    expect(src).toContain('buildCivicSavingsSweep');
    expect(src).toContain('getSavingsReceiveAddressAsync');
  });
});
