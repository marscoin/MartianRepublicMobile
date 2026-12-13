import { Marscoin } from "../../blue_modules/constants";
import { BitcoinUnit } from "../../models/bitcoinUnits";
import { randomBytes } from "../../class/rng";
import { AbstractHDElectrumWallet } from "../../class/wallets/abstract-hd-electrum-wallet";
import { HDLegacyP2PKHWallet } from "../../class";
const ecc = require('tiny-secp256k1');
const BIP32Factory = require('bip32').BIP32Factory;

// Create a bip32 instance using the factory
const bip32Instance = BIP32Factory(ecc);

// import { checkReporting } from "../../blue_modules/balanceAnalytics";
// import checkReporting

const MARSConnection = require("../../blue_modules/MARSConnection");
const { isExactCoinValue, marsToExactZubrins } = require("../../blue_modules/mars-coins");
const pq = require("../../blue_modules/mars-pq");

const bip39 = require("bip39");
const coinSelect = require("coinselect");
const coinSelectSplit = require("coinselect/split");
const bitcoin = require("bitcoinjs-lib");

const seedCache = new WeakMap();
const pqRootCache = new WeakMap();
const changeAllocLocks = new WeakMap();
const externalAllocLocks = new WeakMap();

function serializePerWallet(lockMap, wallet, task) {
  const previous = lockMap.get(wallet) || Promise.resolve();
  const current = previous.catch(() => {}).then(task);
  lockMap.set(wallet, current);
  const cleanup = () => {
    if (lockMap.get(wallet) === current) {
      lockMap.delete(wallet);
    }
  };
  current.then(cleanup, cleanup);
  return current;
}

export class MarsElectrumWallet extends HDLegacyP2PKHWallet {
  static NETWORK = "MARS";
  static type = "marscoin";
  static typeReadable = "Marscoin";
  static chain = BitcoinUnit.MARS;

  constructor(props) {
    super();
    this._txs_by_external_index = {};
    this._txs_by_internal_index = {};
    this._utxo = [];
    this.type = "marscoin";

    this.pending_transactions_raw = [];
    this.spent_transactions_raw = [];
    this.transactions_raw = [];

    // Testing
    this.next_free_address_index = 0;
    this.next_free_change_address_index = 0;
    // Persisted high-water mark so rapid/concurrent sends and restarts before
    // ElectrumX indexes an unconfirmed transaction never reuse change index 0.
    this._reserved_change_address_index = 0;
    this.internal_addresses_cache = {};
    this.external_addresses_cache = {};
    this.gap_limit = 20;
    this._balances_by_external_index = {};
    this._balances_by_internal_index = {};
    this._address_to_wif_cache = {};
    // Post-Quantum (v29.0 P2WPQH / mars1z...) public metadata only; zero PQ private keys persisted.
    this._pq_addresses = {};
    this._balances_by_pq_address = {};
    this._pq_node_id = undefined;

    this.preferredBalanceUnit = BitcoinUnit.MARS;
    this.civic = false;
  }

  timeToRefreshBalance() {
    if (+new Date() - this._lastBalanceFetch >= 5 * 60 * 1000) {
      return true;
    }
    return false;
  }

  timeToRefreshTransaction() {
    for (const tx of this.getTransactions()) {
      if (
        tx?.confirmations < 7 &&
        this._lastTxFetch < +new Date() - 5 * 60 * 1000
      ) {
        return true;
      }
      return false;
    }
  }

  async generate() {
    const buf = await randomBytes(16);
    this.setSecret(bip39.entropyToMnemonic(buf.toString("hex")));
  }

  getAddress() {
    return this.civic ? this._getExternalAddressByIndex(0) : this._address || this._getExternalAddressByIndex(this.next_free_address_index);
  }

  _hasLocalAddressActivity(isInternal, index) {
    const txsMap = isInternal ? this._txs_by_internal_index : this._txs_by_external_index;
    const balMap = isInternal ? this._balances_by_internal_index : this._balances_by_external_index;
    const cachedTxs = txsMap && txsMap[index];
    if (Array.isArray(cachedTxs) && cachedTxs.length > 0) return true;
    const cachedBal = balMap && balMap[index];
    if (cachedBal && ((cachedBal.c || 0) > 0 || (cachedBal.u || 0) > 0)) return true;
    return false;
  }

  _markInternalAddressUsed(address) {
    if (!address) return;
    const upper = this.getNextFreeChangeAddressIndex() + this.gap_limit;
    for (let i = 0; i <= upper; i++) {
      if (this._getInternalAddressByIndex(i) === address) {
        const nextIndex = i + 1;
        this.next_free_change_address_index = Math.max(this.next_free_change_address_index || 0, nextIndex);
        this._reserved_change_address_index = Math.max(this._reserved_change_address_index || 0, nextIndex);
        return;
      }
    }
  }

  _advanceChangeHighWaterFromTxHex(txhex) {
    if (typeof txhex !== 'string' || !txhex) return;
    try {
      const tx = bitcoin.Transaction.fromHex(txhex);
      for (const output of tx.outs || []) {
        try {
          const address = pq.marsOutputScriptToAddress(output.script, Marscoin.mainnet);
          this._markInternalAddressUsed(address);
        } catch (_) {
          // Non-address outputs (e.g. OP_RETURN) cannot be internal change.
        }
      }
    } catch (_) {
      // Never mask a successful broadcast result if txhex cannot be decoded.
    }
  }

  async getAddressAsync() {
    if (this.civic) {
      this._address = this._getExternalAddressByIndex(0);
      return this._address;
    }
    return serializePerWallet(externalAllocLocks, this, async () => {
      const base =
        Number.isInteger(this.next_free_address_index) && this.next_free_address_index >= 0
          ? this.next_free_address_index
          : 0;
      for (let c = 0; c <= this.gap_limit; c++) {
        const index = base + c;
        const address = this._getExternalAddressByIndex(index);
        this.external_addresses_cache[index] = address;

        if (this._hasLocalAddressActivity(false, index)) {
          continue;
        }

        let txs;
        try {
          txs = await MARSConnection.getTransactionsByAddress(address);
        } catch (Err) {
          // A failed lookup does not establish that an address is unused.
          throw new Error('Could not check the receiving address. Please reconnect and try again.');
        }
        if (!Array.isArray(txs)) {
          throw new Error('Could not check the receiving address. Please reconnect and try again.');
        }
        if (txs.length === 0) {
          this.next_free_address_index = index;
          this._address = address;
          return address;
        }
      }
      throw new Error('Could not find an unused receiving address. Refresh this wallet and try again.');
    });
  }

  /**
   * Returns a fresh unused external receiving address distinct from index 0
   * (m/44'/2'/0'/0/i, i >= 1) so general payments into a civic wallet never
   * accumulate on the exposed civic identity address (WO-003).
   */
  async getSavingsReceiveAddressAsync() {
    return serializePerWallet(externalAllocLocks, this, async () => {
      const current =
        Number.isInteger(this.next_free_address_index) && this.next_free_address_index >= 0
          ? this.next_free_address_index
          : 0;
      const base = this.civic ? Math.max(1, current) : current;
      for (let c = 0; c <= this.gap_limit; c++) {
        const index = base + c;
        const address = this._getExternalAddressByIndex(index);
        this.external_addresses_cache[index] = address;

        if (this._hasLocalAddressActivity(false, index)) {
          continue;
        }

        let txs;
        try {
          txs = await MARSConnection.getTransactionsByAddress(address);
        } catch (Err) {
          throw new Error('Could not check the receiving address. Please reconnect and try again.');
        }
        if (!Array.isArray(txs)) {
          throw new Error('Could not check the receiving address. Please reconnect and try again.');
        }
        if (txs.length === 0) {
          this.next_free_address_index = index;
          if (!this.civic) {
            this._address = address;
          }
          return address;
        }
      }
      throw new Error('Could not find an unused receiving address. Refresh this wallet and try again.');
    });
  }

  getNextFreeAddressIndex() {
    return this.next_free_address_index;
  }

  getNextFreeChangeAddressIndex() {
    const next = Number.isInteger(this.next_free_change_address_index) && this.next_free_change_address_index >= 0
      ? this.next_free_change_address_index
      : 0;
    const reserved = Number.isInteger(this._reserved_change_address_index) && this._reserved_change_address_index >= 0
      ? this._reserved_change_address_index
      : 0;
    return Math.max(next, reserved);
  }

  getNetwork() {
    return BitcoinUnit.MARS;
  }

  getDerivationPath() {
    return "m/44'/2'/0'";
  }

  getLatestTransactionTime() {
    if (this.getTransactions().length === 0) {
      return 0;
    }
    let max = 0;
    for (const tx of this.getTransactions()) {
      max = Math.max(new Date(tx.received) * 1, max);
    }
    return new Date(max).toString();
  }

  getPreferredBalanceUnit() {
    for (const value of Object.values(BitcoinUnit)) {
      if (value === this.preferredBalanceUnit) {
        //console.log('this.preferredBalanceUnit', this.preferredBalanceUnit)
        return this.preferredBalanceUnit;
        // console.log('this.preferredBalanceUnit', this.preferredBalanceUnit)
      }
    }
    return BitcoinUnit.MARS;
  }

  checkValidity() {

  }

  validateMnemonic() {
    // console.log('==== [MARS] ValidateMnemonic ====');
    return bip39.validateMnemonic(this.secret);
  }

  setSecret(newSecret) {
    if (this.secret !== newSecret) this.clearDerivedData();
    this.secret = newSecret.trim().toLowerCase();
    this.secret = this.secret
      .replace(/[^a-zA-Z0-9]/g, " ")
      .replace(/\s+/g, " ");
    return this;
  }
  setPassphrase(passphrase) {
    if (this.passphrase !== passphrase) this.clearDerivedData();
    this.passphrase = passphrase;
  }

  clearDerivedData() {
    this._xpub = undefined;
    this._node0 = undefined;
    this._node1 = undefined;
    this._address = undefined;
    this.external_addresses_cache = {};
    this.internal_addresses_cache = {};
    this._address_to_wif_cache = {};
    this.next_free_address_index = 0;
    this.next_free_change_address_index = 0;
    this._reserved_change_address_index = 0;
    this._utxo = [];
    this._balances_by_external_index = {};
    this._balances_by_internal_index = {};
    this._txs_by_external_index = {};
    this._txs_by_internal_index = {};
    this._pq_addresses = {};
    this._balances_by_pq_address = {};
    this._pq_node_id = undefined;
    pqRootCache.delete(this);
  }

  // -------------------------------------------------------------------------
  // Post-Quantum (v29.0 Stage 1: PQ HD v1 + P2WPQH mars1z...)
  // -------------------------------------------------------------------------

  isPQActive(tipHeight) {
    const height =
      Number.isInteger(tipHeight)
        ? tipHeight
        : typeof MARSConnection.getVerifiedBlockheight === 'function'
          ? MARSConnection.getVerifiedBlockheight()
          : 0;
    return pq.isPQWalletSafe(height);
  }

  _getPQRootNode() {
    const seed = this._getSeed();
    const cached = pqRootCache.get(this);
    if (cached && cached.seed.equals(seed)) return cached.root;
    const root = pq.PQHDNode.fromSeed(seed);
    this._pq_node_id = root.encodeNodeId();
    pqRootCache.set(this, { seed, root });
    return root;
  }

  isPQAddress(address) {
    return Boolean(address && this._pq_addresses && this._pq_addresses[address]);
  }

  getAllPQAddresses({ change = null } = {}) {
    if (!this._pq_addresses) return [];
    return Object.entries(this._pq_addresses)
      .filter(([, meta]) => change === null || Boolean(meta.change) === Boolean(change))
      .sort((a, b) => (a[1].change - b[1].change) || (a[1].index - b[1].index))
      .map(([addr]) => addr);
  }

  async getNewPQAddressAsync({ forChange = false, tipHeight, account = 0 } = {}) {
    if (!this.isPQActive(tipHeight)) {
      throw new Error(
        `Post-quantum (mars1z...) addresses unlock after block ${pq.MAINNET_PQ_ACTIVATION_HEIGHT.toLocaleString()} (+${pq.MAINNET_PQ_REORG_MARGIN} block safety margin).`,
      );
    }
    if (!this._pq_addresses) this._pq_addresses = {};
    const changeInt = forChange ? 1 : 0;
    const coinType = pq.PQ_COIN_TYPE_MAINNET;
    const usedIndices = Object.values(this._pq_addresses)
      .filter(m => m.change === changeInt && m.coinType === coinType && (m.account || 0) === account)
      .map(m => m.index);
    const nextIdx = usedIndices.length ? Math.max(...usedIndices) + 1 : 0;

    const root = this._getPQRootNode();
    const path = pq.pqKeyPath(coinType, account, forChange, nextIdx);
    const { pk, address } = root.derivePath(path).deriveKeypair(pq.PARAM_SET_SLH_DSA_SHA2_128S, Marscoin.mainnet.bech32);
    this._pq_addresses[address] = {
      pubkey: pk.toString('hex'),
      change: changeInt,
      index: nextIdx,
      coinType,
      account,
      paramSet: pq.PARAM_SET_SLH_DSA_SHA2_128S,
    };
    return address;
  }

  async getPQChangeAddressAsync({ tipHeight, account = 0 } = {}) {
    if (!this.isPQActive(tipHeight)) {
      throw new Error(
        `Post-quantum (mars1z...) addresses unlock after block ${pq.MAINNET_PQ_ACTIVATION_HEIGHT.toLocaleString()} (+${pq.MAINNET_PQ_REORG_MARGIN} block safety margin).`,
      );
    }
    const existing = this.getAllPQAddresses({ change: true });
    for (const addr of existing) {
      const bal = this._balances_by_pq_address && this._balances_by_pq_address[addr];
      if (!bal || ((bal.c || 0) === 0 && (bal.u || 0) === 0)) {
        return addr;
      }
    }
    return this.getNewPQAddressAsync({ forChange: true, tipHeight, account });
  }

  _derivePQSignerForAddress(address) {
    const meta = this._pq_addresses && this._pq_addresses[address];
    if (!meta) throw new Error(`Could not find PQ metadata for ${address}`);
    const root = this._getPQRootNode();
    const path = pq.pqKeyPath(meta.coinType, meta.account || 0, Boolean(meta.change), meta.index);
    const kp = root.derivePath(path).deriveKeypair(meta.paramSet || pq.PARAM_SET_SLH_DSA_SHA2_128S, Marscoin.mainnet.bech32);
    if (kp.pk.toString('hex') !== meta.pubkey || kp.address !== address) {
      throw new Error('Derived PQ keypair did not match stored wallet metadata');
    }
    return { pk: kp.pk, sk: kp.sk, paramSetId: meta.paramSet || pq.PARAM_SET_SLH_DSA_SHA2_128S };
  }

  setCivic() {
    this.civic = true;
    return this;
  }

  /**
   * @return {Buffer} wallet seed
   */
  _getSeed() {
    const mnemonic = this.secret;
    const passphrase = this.passphrase;
    // Turning the words into a seed is deliberately slow (thousands of hash
    // rounds). A key is needed for every coin, so do it once per wallet and
    // keep the result in memory only: the WeakMap is never written to storage.
    const cached = seedCache.get(this);
    if (cached && cached.mnemonic === mnemonic && cached.passphrase === passphrase) return cached.seed;
    const seed = bip39.mnemonicToSeedSync(mnemonic, passphrase);
    seedCache.set(this, { mnemonic, passphrase, seed });
    return seed;
  }

  getXpub() {
    // Cache
    if (this._xpub) {
      return this._xpub; // cache hit
    }
    const seed = this._getSeed();
    const root = bitcoin.bip32.fromSeed(seed, Marscoin.mainnet);

    const path = this.getDerivationPath();
    const child = root.derivePath(path).neutered();
    this._xpub = child.toBase58();

    return this._xpub;
  }

  nodeToLegacyAddress(hdNode) {
    return bitcoin.payments.p2pkh({
      pubkey: hdNode.publicKey,
      network: Marscoin.mainnet,
    }).address;
  }

  _getExternalAddressByIndex(index) {
    // console.log(" ==== [MARS] getExternalAddressByIndex ====");
    return this._getNodeAddressByIndex(0, index);
  }

  _getInternalAddressByIndex(index) {
    // console.log("==== [MARS] getInternalAddressByIndex ====");
    return this._getNodeAddressByIndex(1, index);
  }

  _getNodeAddressByIndex(node, index) {
    // console.log("==== [MARS] getNodeAddressByIndex ====");
    index = index * 1; // cast to int

    if (node === 0) {
      if (this.external_addresses_cache[index])
        return this.external_addresses_cache[index]; // cache hit
    }

    if (node === 1) {
      if (this.internal_addresses_cache[index])
        return this.internal_addresses_cache[index]; // cache hit
    }

    if (node === 0 && (!this._node0 || typeof this._node0.derive !== 'function')) {
      const xpub = this.getXpub();
      // console.log('HDNode!!!',HDNode)
      const hdNode = bip32Instance.fromBase58(xpub, Marscoin.mainnet);
      this._node0 = hdNode.derive(node);
    }

    if (node === 1 && (!this._node1 || typeof this._node1.derive !== 'function')) {

      const xpub = this.getXpub();
      const hdNode = bip32Instance.fromBase58(xpub, Marscoin.mainnet);
      this._node1 = hdNode.derive(node);
    }

    let address;
    if (node === 0) {
      address = this.nodeToLegacyAddress(this._node0.derive(index));
    }

    if (node === 1) {
      address = this.nodeToLegacyAddress(this._node1.derive(index));
    }

    if (node === 0) {
      return (this.external_addresses_cache[index] = address);
    }

    if (node === 1) {
      return (this.internal_addresses_cache[index] = address);
    }
  }

  async getChangeAddressAsync() {
    return serializePerWallet(changeAllocLocks, this, async () => {
      const base = this.getNextFreeChangeAddressIndex();
      for (let offset = 0; offset <= this.gap_limit; offset++) {
        const index = base + offset;
        const address = this._getInternalAddressByIndex(index);
        this.internal_addresses_cache[index] = address;
        if (this._hasLocalAddressActivity(true, index)) {
          continue;
        }
        const history = await MARSConnection.getTransactionsByAddress(address);
        if (!Array.isArray(history)) {
          throw new Error('Could not check the change address. Please reconnect and try again.');
        }
        if (history.length === 0) {
          this.next_free_change_address_index = Math.max(this.next_free_change_address_index || 0, index);
          this._reserved_change_address_index = index + 1;
          return address;
        }
      }
      throw new Error('Could not find an unused change address. Refresh this wallet and try again.');
    });
  }

  async fetchBalance() {

    try {
      if (
        this.next_free_change_address_index === 0 &&
        this.next_free_address_index === 0
      ) {
        // doing binary search for last used address:
        this.next_free_change_address_index =
          await this._binarySearchIterationForInternalAddress(1000);
        this._reserved_change_address_index = Math.max(
          this._reserved_change_address_index || 0,
          this.next_free_change_address_index
        );
        this.next_free_address_index =
          await this._binarySearchIterationForExternalAddress(1000);
      } // end rescanning fresh wallet

      // finally fetching balance
      await this._fetchBalance();
    } catch (err) {
      console.warn(err);
    }
  }

  getBalance() {
    // console.log('==== [MARS] GetBalance() ====');
    let ret = 0;
    for (const bal of Object.values(this._balances_by_external_index)) {
      ret += bal.c;
    }
    for (const bal of Object.values(this._balances_by_internal_index)) {
      ret += bal.c;
    }
    for (const bal of Object.values(this._balances_by_pq_address || {})) {
      ret += bal.c || 0;
    }

    return (
      ret +
      (this.getUnconfirmedBalance() < 0 ? this.getUnconfirmedBalance() : 0)
    );
  }

  async _fetchBalance() {

    // probing future addressess in hierarchy whether they have any transactions, in case
    // our 'next free addr' pointers are lagging behind
    // for that we are gona batch fetch history for all addresses between last used and last used + gap_limit

    const lagAddressesToFetch = [];
    for (
      let c = this.next_free_address_index;
      c < this.next_free_address_index + this.gap_limit;
      c++
    ) {
      lagAddressesToFetch.push(this._getExternalAddressByIndex(c));
    }
    for (
      let c = this.next_free_change_address_index;
      c < this.next_free_change_address_index + this.gap_limit;
      c++
    ) {
      lagAddressesToFetch.push(this._getInternalAddressByIndex(c));
    }

    const txs =
      await MARSConnection.multiGetHistoryByAddress(lagAddressesToFetch); // <------ electrum call

    const prevExternalIndex = this.next_free_address_index;
    for (
      let c = this.next_free_address_index;
      c < this.next_free_address_index + this.gap_limit;
      c++
    ) {
      const address = this._getExternalAddressByIndex(c);
      if (
        txs[address] &&
        Array.isArray(txs[address]) &&
        txs[address].length > 0
      ) {
        // whoa, someone uses our wallet outside! better catch up
        this.next_free_address_index = c + 1;
      }
    }
    if (!this.civic && this.next_free_address_index !== prevExternalIndex) {
      this._address = this._getExternalAddressByIndex(this.next_free_address_index);
    }

    for (
      let c = this.next_free_change_address_index;
      c < this.next_free_change_address_index + this.gap_limit;
      c++
    ) {
      const address = this._getInternalAddressByIndex(c);
      if (
        txs[address] &&
        Array.isArray(txs[address]) &&
        txs[address].length > 0
      ) {
        // whoa, someone uses our wallet outside! better catch up
        this.next_free_change_address_index = c + 1;
      }
    }
    this._reserved_change_address_index = Math.max(
      this._reserved_change_address_index || 0,
      this.next_free_change_address_index
    );

    // next, business as usuall. fetch balances

    const addresses2fetch = [];

    // generating all involved addresses.
    // basically, refetch all from index zero to maximum. doesnt matter
    // since we batch them 100 per call

    // external
    for (let c = 0; c < this.next_free_address_index + this.gap_limit; c++) {
      addresses2fetch.push(this._getExternalAddressByIndex(c));
    }

    // internal
    for (
      let c = 0;
      c < this.next_free_change_address_index + this.gap_limit;
      c++
    ) {
      addresses2fetch.push(this._getInternalAddressByIndex(c));
    }

    // post-quantum (mars1z...) addresses
    const pqAddrs = this.getAllPQAddresses();
    for (const pqAddr of pqAddrs) {
      addresses2fetch.push(pqAddr);
    }

    const balances =
      await MARSConnection.multiGetBalanceByAddress(addresses2fetch);
    // console.log('balanceReturn');
    // console.log(balances);

    // converting to a more compact internal format
    for (let c = 0; c < this.next_free_address_index + this.gap_limit; c++) {
      const addr = this._getExternalAddressByIndex(c);
      if (balances.addresses[addr]) {
        // first, if balances differ from what we store - we delete transactions for that
        // address so next fetchTransactions() will refetch everything
        if (this._balances_by_external_index[c]) {
          if (
            this._balances_by_external_index[c].c !==
              balances.addresses[addr].confirmed ||
            this._balances_by_external_index[c].u !==
              balances.addresses[addr].unconfirmed
          ) {
            delete this._txs_by_external_index[c];
          }
        }
        // update local representation of balances on that address:
        this._balances_by_external_index[c] = {
          c: balances.addresses[addr].confirmed,
          u: balances.addresses[addr].unconfirmed,
        };
      }
    }
    for (
      let c = 0;
      c < this.next_free_change_address_index + this.gap_limit;
      c++
    ) {
      const addr = this._getInternalAddressByIndex(c);
      if (balances.addresses[addr]) {
        // first, if balances differ from what we store - we delete transactions for that
        // address so next fetchTransactions() will refetch everything
        if (this._balances_by_internal_index[c]) {
          if (
            this._balances_by_internal_index[c].c !==
              balances.addresses[addr].confirmed ||
            this._balances_by_internal_index[c].u !==
              balances.addresses[addr].unconfirmed
          ) {
            delete this._txs_by_internal_index[c];
          }
        }
        // update local representation of balances on that address:
        this._balances_by_internal_index[c] = {
          c: balances.addresses[addr].confirmed,
          u: balances.addresses[addr].unconfirmed,
        };
      }
    }

    if (!this._balances_by_pq_address) this._balances_by_pq_address = {};
    for (const pqAddr of pqAddrs) {
      if (balances.addresses[pqAddr]) {
        this._balances_by_pq_address[pqAddr] = {
          c: balances.addresses[pqAddr].confirmed,
          u: balances.addresses[pqAddr].unconfirmed,
        };
      }
    }

    // checkReporting(this.getBalance(), BitcoinUnit.MARS);

    this._lastBalanceFetch = +new Date();
  }

  /**
   * Validates any address, including legacy, p2sh, bech32 v0, and bech32m P2WPQH (mars1z...)
   *
   * @param address
   * @returns {boolean}
   */
  isAddressValid(address) {
    try {
      pq.marsAddressToOutputScript(address, Marscoin.mainnet);
      return true;
    } catch (e) {
      return false;
    }
  }

  coinselect(utxos, targets, feeRate, changeAddress) {
    if (!this.isAddressValid(changeAddress)) throw new Error('A valid Marscoin change address is required.');
    if (!Number.isFinite(feeRate) || feeRate < 1) throw new Error('Enter a valid fee rate in zubrins per byte.');
    if (!targets.length) throw new Error('No destination provided.');
    for (const target of targets) {
      if (!target.script && !this.isAddressValid(target.address)) throw new Error('The destination is not a valid Marscoin address.');
      if ('value' in target && (!Number.isSafeInteger(target.value) || target.value < (target.script ? 0 : 1))) {
        throw new Error('The transaction amount must be a whole number of zubrins.');
      }
    }
    if (utxos.some(input => !Number.isSafeInteger(input.value) || input.value <= 0)) throw new Error('Refresh the wallet before sending.');

    let algo = coinSelect;
    if (targets.some((i) => !("value" in i))) {
      algo = coinSelectSplit;
    }

    const { inputs, outputs, fee } = algo(utxos, targets, feeRate);

    if (!inputs || !outputs) {
      throw new Error("Not enough balance");
    }

    return { inputs, outputs, fee };
  }

  // ggetPassport() {}

  getUtxo(respectFrozen = false) {

    // Only coins the network reported. This used to fall back to coins worked
    // out from stored transactions when there were none: that list is stale by
    // construction (it cannot see spends or receipts the phone has not
    // fetched) and so must never be spent from.
    let ret = this._utxo || [];
    if (!respectFrozen) {
      ret = ret.filter(
        ({ txid, vout }) => !this.getUTXOMetadata(txid, vout).frozen
      );
    }

    return ret;
  }

  weOwnAddress(address) {
    if (!address) return false;
    const cleanAddress = address;
    if (this.isPQAddress(cleanAddress)) return true;

    for (let c = 0; c < this.next_free_address_index + this.gap_limit; c++) {
      if (this._getExternalAddressByIndex(c) === cleanAddress) return true;
    }
    for (
      let c = 0;
      c < this.next_free_change_address_index + this.gap_limit;
      c++
    ) {
      if (this._getInternalAddressByIndex(c) === cleanAddress) return true;
    }
    return false;
  }

  getDerivedUtxoFromOurTransaction(returnSpentUtxoAsWell = false) {

    const utxos = [];

    // its faster to pre-build hashmap of owned addresses than to query `this.weOwnAddress()`, which in turn
    // iterates over all addresses in hierarchy
    const ownedAddressesHashmap = {};
    for (let c = 0; c < this.next_free_address_index + 1; c++) {
      ownedAddressesHashmap[this._getExternalAddressByIndex(c)] = true;
    }
    for (let c = 0; c < this.next_free_change_address_index + 1; c++) {
      ownedAddressesHashmap[this._getInternalAddressByIndex(c)] = true;
    }

    for (const tx of this.getTransactions()) {
      for (const output of tx.outputs) {

        let address = false;
        if (
          output.scriptPubKey &&
          output.scriptPubKey.addresses &&
          output.scriptPubKey.addresses[0]
        ) {
          address = output.scriptPubKey.addresses[0];
        }
        if (ownedAddressesHashmap[address]) {
          // Exact zubrins or nothing: never a rounded or missing amount.
          const value = marsToExactZubrins(output.value);
          if (value === null) continue;
          utxos.push({
            txid: tx.txid,
            txId: tx.txid,
            hex: tx.hex,
            vout: output.n,
            address,
            value,
            amount: value,
            confirmations: tx.confirmations,
            wif: false,
            height:
              MARSConnection.estimateCurrentBlockheight() - tx.confirmations,
          });
        }
      }
    }

    if (returnSpentUtxoAsWell) return utxos;

    // got all utxos we ever had. lets filter out the ones that are spent:
    const ret = [];
    for (const utxo of utxos) {
      let spent = false;
      for (const tx of this.getTransactions()) {
        for (const input of tx.inputs) {
          if (input.txid === utxo.txid && input.vout === utxo.vout)
            spent = true;
          // utxo we got previously was actually spent right here ^^
        }
      }

      if (!spent) {
        // filling WIFs only for legit unspent UTXO, as it is a slow operation
        utxo.wif = this._getWifForAddress(utxo.address);
        ret.push(utxo);
      }
    }

    return ret;
  }

  _getExternalWIFByIndex(index) {

    return this._getWIFByIndex(false, index);
  }

  _getInternalWIFByIndex(index) {
    return this._getWIFByIndex(true, index);
  }

  _getWIFByIndex(internal, index) {

    try {
      const seed = this._getSeed(); // Make sure this returns a Buffer
      const network = Marscoin.mainnet; // Using Marscoin network definitions
      const root = bitcoin.bip32.fromSeed(seed, Marscoin.mainnet);
      //const root = bip32.fromSeed(seed, network); // Use the Marscoin network configuration
      const path = `m/44'/${network.bip44}'/0'/${internal ? 1 : 0}/${index}`;
      const child = root.derivePath(path);
      return child.toWIF();
  } catch (error) {
      console.error('Could not derive the Marscoin signing key');
      return false;
  }
    // if (!this.secret) return false;
    // const seed = this._getSeed();
    // //const root = HDNode.fromSeed(seed, Marscoin.mainnet);
    // const root = bitcoin.bip32.fromSeed(seed, Marscoin.mainnet);
    // const path = `m/44'/2'/0'/${internal ? 1 : 0}/${index}`;
    // const child = root.derivePath(path);
    // return child.toWIF();
  }

  _getWifForAddress(address) {
    //console.log("==== [MARS] _getWifForAddress ====");
    if (this._address_to_wif_cache[address])
      return this._address_to_wif_cache[address]; // cache hit

    // fast approach, first lets iterate over all addressess we have in cache
    for (const index of Object.keys(this.internal_addresses_cache)) {
      if (this._getInternalAddressByIndex(index) === address) {
        return (this._address_to_wif_cache[address] =
          this._getInternalWIFByIndex(index));
      }
    }

    for (const index of Object.keys(this.external_addresses_cache)) {
      if (this._getExternalAddressByIndex(index) === address) {
        return (this._address_to_wif_cache[address] =
          this._getExternalWIFByIndex(index));
      }
    }

    // no luck - lets iterate over all addresses we have up to first unused address index
    for (
      let c = 0;
      c <= this.next_free_change_address_index + this.gap_limit;
      c++
    ) {
      const possibleAddress = this._getInternalAddressByIndex(c);
      if (possibleAddress === address) {
        return (this._address_to_wif_cache[address] =
          this._getInternalWIFByIndex(c));
      }
    }

    for (let c = 0; c <= this.next_free_address_index + this.gap_limit; c++) {
      const possibleAddress = this._getExternalAddressByIndex(c);
      if (possibleAddress === address) {
        return (this._address_to_wif_cache[address] =
          this._getExternalWIFByIndex(c));
      }
    }

    throw new Error("Could not find WIF for " + address);
  }

  async fetchUtxo() {
    // fetching utxo of addresses that only have some balance
    let addressess = [];

    // considering confirmed balance:
    for (let c = 0; c < this.next_free_address_index + this.gap_limit; c++) {
      if (
        this._balances_by_external_index[c] &&
        this._balances_by_external_index[c].c &&
        this._balances_by_external_index[c].c > 0
      ) {
        addressess.push(this._getExternalAddressByIndex(c));
      }
    }
    for (
      let c = 0;
      c < this.next_free_change_address_index + this.gap_limit;
      c++
    ) {
      if (
        this._balances_by_internal_index[c] &&
        this._balances_by_internal_index[c].c &&
        this._balances_by_internal_index[c].c > 0
      ) {
        addressess.push(this._getInternalAddressByIndex(c));
      }
    }

    // considering UNconfirmed balance:
    for (let c = 0; c < this.next_free_address_index + this.gap_limit; c++) {
      if (
        this._balances_by_external_index[c] &&
        this._balances_by_external_index[c].u &&
        this._balances_by_external_index[c].u > 0
      ) {
        addressess.push(this._getExternalAddressByIndex(c));
      }
    }
    for (
      let c = 0;
      c < this.next_free_change_address_index + this.gap_limit;
      c++
    ) {
      if (
        this._balances_by_internal_index[c] &&
        this._balances_by_internal_index[c].u &&
        this._balances_by_internal_index[c].u > 0
      ) {
        addressess.push(this._getInternalAddressByIndex(c));
      }
    }

    // post-quantum (mars1z...) addresses with confirmed or unconfirmed balance
    for (const [pqAddr, bal] of Object.entries(this._balances_by_pq_address || {})) {
      if (bal && ((bal.c || 0) > 0 || (bal.u || 0) > 0)) {
        addressess.push(pqAddr);
      }
    }

    // note: we could remove checks `.c` and `.u` to simplify code, but the resulting `addressess` array would be bigger, thus bigger batch
    // to fetch (or maybe even several fetches), which is not critical but undesirable.
    // anyway, result has `.confirmations` property for each utxo, so outside caller can easily filter out unconfirmed if he wants to

    addressess = [...new Set(addressess)]; // deduplicate just for any case
    //console.log('!!!!!!!!!!!!!!!addressess', addressess)
    const fetchedUtxo = await MARSConnection.multiGetUtxoByAddress(addressess);
    //console.log('!!!!!!!!!!!!!!!fetchedUtxo', fetchedUtxo)
    let fresh = [];
    for (const arr of Object.values(fetchedUtxo)) {
      //console.log(arr);
      fresh = fresh.concat(arr);
    }
    // A coin without an exact, positive value (an empty output someone sent to
    // one of our addresses, for instance) cannot be spent. Leave it out rather
    // than refuse the whole wallet because of it.
    const usable = fresh.filter(coin => isExactCoinValue(coin?.value));
    this._unusableCoins = fresh.length - usable.length;
    if (this._unusableCoins) console.log(`fetchUtxo: left out ${this._unusableCoins} coin(s) without a spendable value`);
    this._utxo = usable;

    // backward compatibility TODO: remove when we make sure `.utxo` is not used
    this.utxo = this._utxo;
    // this belongs in `.getUtxo()`
    for (const u of this.utxo) {
      //console.log("-- [fetchUtxo] utxo " + JSON.stringify(u));
      u.txid = u.txId;
      u.hex = u.hex;
      u.amount = u.value;
      if (pq.isP2WPQHAddress(u.address)) {
        u.isPQ = true;
        u.wif = null;
      } else {
        u.wif = this._getWifForAddress(u.address);
      }
      if (!u.confirmations && u.height)
        u.confirmations =
          MARSConnection.estimateCurrentBlockheight() - u.height;
    }
    this.utxo = this.utxo.sort((a, b) => a.amount - b.amount);
  }

  async fetchTransactions() {

    // if txs are absent for some internal address in hierarchy - this is a sign
    // we should fetch txs for that address
    // OR if some address has unconfirmed balance - should fetch it's txs
    // OR some tx for address is unconfirmed
    // OR some tx has < 7 confirmations

    // fetching transactions in batch: first, getting batch history for all addresses,
    // then batch fetching all involved txids
    // finally, batch fetching txids of all inputs (needed to see amounts & addresses of those inputs)
    // then we combine it all together

    const knownAddresses = []

    // Build list of known addresses
    for (let c = 0; c < this.next_free_address_index + 1; c++) {
      knownAddresses.push(this._getExternalAddressByIndex(c))
    }
    for (let c = 0; c < this.next_free_change_address_index + 1; c++) {
      knownAddresses.push(this._getInternalAddressByIndex(c))
    }

    // Create an array of addresses to check
    const addressesToFetch = []

    // Add some extra addresses beyond what we know we've used, to catch any we might have missed
    for (let c = 0; c < this.next_free_address_index + this.gap_limit; c++) {
      addressesToFetch.push(this._getExternalAddressByIndex(c))
    }
    for (let c = 0; c < this.next_free_change_address_index + this.gap_limit; c++) {
      addressesToFetch.push(this._getInternalAddressByIndex(c))
    }

    // Create a new array with unique addresses instead of reassigning addresses2fetch
    const uniqueAddresses = [...new Set(addressesToFetch)]

    // Fetch transaction histories for all addresses
    const histories = await MARSConnection.multiGetHistoryByAddress(uniqueAddresses)

    // Log how many transactions we found
    let txCount = 0
    for (const addr in histories) {
      if (histories[addr] && histories[addr].length > 0) {

        txCount += histories[addr].length
      }
    }

    const txs = {}
    for (const history of Object.values(histories)) {
      for (const tx of history) {
        txs[tx.tx_hash] = tx
      }
    }

    // next, batch fetching each txid we got
    const txdatas = await MARSConnection.multiGetTransactionByTxid(
      Object.keys(txs)
    )

    // now, tricky part. we collect all transactions from inputs (vin), and batch fetch them too.
    // then we combine all this data (we need inputs to see source addresses and amounts)
    const vinTxids = []
    for (const txdata of Object.values(txdatas)) {
      for (const vin of txdata.vin) {
        vinTxids.push(vin.txid)
      }
    }
    const vintxdatas = await MARSConnection.multiGetTransactionByTxid(vinTxids)

    // fetched all transactions from our inputs. now we need to combine it.
    // iterating all _our_ transactions:

    // Debug: Inspect transaction data structure
    if (Object.keys(txdatas).length > 0) {
      const sampleTxid = Object.keys(txdatas)[0]

      // Check vintxdatas structure
      if (Object.keys(vintxdatas).length > 0) {
        const sampleVinTxid = Object.keys(vintxdatas)[0]

      } else {

      }
    }

    // Helper function to safely access nested properties
    const safeGet = (obj, path) => {
      try {
        return path.split(".").reduce((o, key) => o && o[key], obj)
      } catch (e) {
        return undefined
      }
    }

    for (const txid of Object.keys(txdatas)) {
      try {
        // iterating all inputs our our single transaction:
        for (let inpNum = 0; inpNum < txdatas[txid].vin.length; inpNum++) {
          try {
            const input = txdatas[txid].vin[inpNum]
            const inpTxid = input.txid

            // Handle potential change in vout property name (could be vout, n, or other)
            const inpVout = input.vout !== undefined ? input.vout : 
                            input.n !== undefined ? input.n : undefined

            // got txid and output number of _previous_ transaction we should look into
            if (inpTxid && inpVout !== undefined && vintxdatas[inpTxid]) {
              const vout = vintxdatas[inpTxid].vout

              // Check if vout exists and has the right index as a number or string
              const voutIndex = String(inpVout)
              const voutData = vout && (vout[inpVout] || vout[voutIndex])

              if (voutData) {
                // Handle potential changes in scriptPubKey structure
                const scriptPubKey = voutData.scriptPubKey

                if (scriptPubKey) {
                  // Try different possible locations for addresses
                  const addresses = scriptPubKey.addresses || 
                                   (scriptPubKey.address ? [scriptPubKey.address] : null) ||
                                   (scriptPubKey.addressHash ? [scriptPubKey.addressHash] : null)

                  if (addresses) {
                    txdatas[txid].vin[inpNum].addresses = addresses
                  }
                }

                // Handle potential changes in value property
                const value = voutData.value !== undefined ? voutData.value : voutData.amount
                if (value !== undefined) {
                  txdatas[txid].vin[inpNum].value = value
                }
              } else {

              }
            }
          } catch (inputError) {

          }
        }
      } catch (txError) {

      }
    }

    // now purge all unconfirmed txs from internal hashmaps, since some may be evicted from mempool because they became invalid
    // or replaced. hashmaps are going to be re-populated anyways, since we fetched TXs for addresses with unconfirmed TXs
    for (let c = 0; c < this.next_free_address_index + this.gap_limit; c++) {
      if (Array.isArray(this._txs_by_external_index[c])) {
        this._txs_by_external_index[c] = this._txs_by_external_index[c].filter(
          (tx) => !!tx?.confirmations
        )
      }
    }
    for (
      let c = 0;
      c < this.next_free_change_address_index + this.gap_limit;
      c++
    ) {
      if (Array.isArray(this._txs_by_internal_index[c])) {
        this._txs_by_internal_index[c] = this._txs_by_internal_index[c].filter(
          (tx) => !!tx?.confirmations
        )
      }
    }

    // now, we need to put transactions in all relevant `cells` of internal hashmaps: this._txs_by_internal_index && this._txs_by_external_index

    // Helper function to safely process transactions
    const processTxForAddress = (tx, addressIndex, isInternal) => {
      try {
        const targetMap = isInternal
          ? this._txs_by_internal_index
          : this._txs_by_external_index
        const getAddressFn = isInternal
          ? this._getInternalAddressByIndex.bind(this)
          : this._getExternalAddressByIndex.bind(this)
        const address = getAddressFn(addressIndex)

        // Initialize the array if it doesn't exist
        targetMap[addressIndex] = targetMap[addressIndex] || []

        // Create a standardized transaction object
        const standardTx = {
          txid: tx.txid,
          hash: tx.hash || tx.txid,
          version: tx.version,
          size: tx.size,
          locktime: tx.locktime,
          blocktime: tx.blocktime,
          blockhash: tx.blockhash,
          confirmations: tx.confirmations || 0,
          inputs: [], // Will populate with standardized inputs
          outputs: [], // Will populate with standardized outputs
          hex: tx.hex
        }

        // Standardize inputs
        if (Array.isArray(tx.vin)) {
          standardTx.inputs = tx.vin.map(input => ({
            txid: input.txid,
            vout: input.vout !== undefined ? input.vout : input.n,
            sequence: input.sequence,
            addresses: input.addresses || [],
            value: input.value || 0,
          }))
        }

        // Standardize outputs
        if (Array.isArray(tx.vout)) {
          standardTx.outputs = tx.vout.map(output => ({
            n: output.n,
            value: output.value,
            scriptPubKey: output.scriptPubKey || {},
          }))
        }

        // Check if this transaction already exists
        let replaced = false
        for (let i = 0; i < targetMap[addressIndex].length; i++) {
          if (targetMap[addressIndex][i].txid === standardTx.txid) {
            replaced = true
            targetMap[addressIndex][i] = standardTx
            break
          }
        }

        // Add if not replaced
        if (!replaced) {
          targetMap[addressIndex].push(standardTx)
        }
      } catch (error) {

      }
    }

    // Process external addresses
    for (let c = 0; c < this.next_free_address_index + this.gap_limit; c++) {
      const externalAddress = this._getExternalAddressByIndex(c)

      for (const txid in txdatas) {
        const tx = txdatas[txid]
        let isRelevant = false

        // Check inputs
        if (Array.isArray(tx.vin)) {
          for (const vin of tx.vin) {
            if (
              vin.addresses &&
              vin.addresses.indexOf(externalAddress) !== -1
            ) {
              isRelevant = true
              break
            }
          }
        }

        // Check outputs
        if (!isRelevant && Array.isArray(tx.vout)) {
          for (const vout of tx.vout) {
            const addresses =
              vout.scriptPubKey &&
              (vout.scriptPubKey.addresses ||
                (vout.scriptPubKey.address
                  ? [vout.scriptPubKey.address]
                  : null))

            if (addresses && addresses.indexOf(externalAddress) !== -1) {
              isRelevant = true
              break
            }
          }
        }

        if (isRelevant) {
          processTxForAddress(tx, c, false)
        }
      }
    }

    // Process internal addresses
    for (
      let c = 0;
      c < this.next_free_change_address_index + this.gap_limit;
      c++
    ) {
      const internalAddress = this._getInternalAddressByIndex(c)

      for (const txid in txdatas) {
        const tx = txdatas[txid]
        let isRelevant = false

        // Check inputs
        if (Array.isArray(tx.vin)) {
          for (const vin of tx.vin) {
            if (
              vin.addresses &&
              vin.addresses.indexOf(internalAddress) !== -1
            ) {
              isRelevant = true
              break
            }
          }
        }

        // Check outputs
        if (!isRelevant && Array.isArray(tx.vout)) {
          for (const vout of tx.vout) {
            const addresses =
              vout.scriptPubKey &&
              (vout.scriptPubKey.addresses ||
                (vout.scriptPubKey.address
                  ? [vout.scriptPubKey.address]
                  : null))

            if (addresses && addresses.indexOf(internalAddress) !== -1) {
              isRelevant = true
              break
            }
          }
        }

        if (isRelevant) {
          processTxForAddress(tx, c, true)
        }
      }
    }

    this._lastTxFetch = +new Date()
  }

  getTransactions() {

    let txs = []

    for (const addressTxs of Object.values(this._txs_by_external_index)) {
      txs = txs.concat(addressTxs)
    }
    for (const addressTxs of Object.values(this._txs_by_internal_index)) {
      txs = txs.concat(addressTxs)
    }

    if (txs.length === 0) return [] // guard clause; so we wont spend time calculating addresses

    // Build hashmap of owned addresses for faster lookup
    const ownedAddressesHashmap = {}
    for (let c = 0; c < this.next_free_address_index + 1; c++) {
      ownedAddressesHashmap[this._getExternalAddressByIndex(c)] = true
    }
    for (let c = 0; c < this.next_free_change_address_index + 1; c++) {
      ownedAddressesHashmap[this._getInternalAddressByIndex(c)] = true
    }
    // hack: in case this code is called from LegacyWallet:
    if (this.getAddress()) ownedAddressesHashmap[this.getAddress()] = true

    const ret = []
    for (const tx of txs) {
      const processedTx = {
        received: tx.blocktime ? tx.blocktime * 1000 : +new Date() - 30 * 1000, // unconfirmed
        confirmations: tx?.confirmations || 0, // unconfirmed
        hash: tx.txid,
        txid: tx.txid,
        value: 0,
        hex: tx.hex,
        inputs: tx.inputs || tx.vin || [],
        outputs: tx.outputs || tx.vout || []
      }

      // Calculate inputs and outputs amounts for this transaction
      let totalInputsFromOurWallet = 0;
      let totalOutputsToOurWallet = 0;
      let totalExternalOutputs = 0;

      // Check inputs from our wallet
      for (const input of processedTx.inputs) {
        const inputAddresses = input.addresses || (input.address ? [input.address] : []);
        if (inputAddresses.some(addr => ownedAddressesHashmap[addr])) {
          const inputValue = parseFloat(input.value) || 0;
          totalInputsFromOurWallet += inputValue;

        }
      }

      // Check outputs to our wallet and external addresses
      for (const output of processedTx.outputs) {
        const scriptPubKey = output.scriptPubKey || {};
        const outputAddress = scriptPubKey.address || 
                             (scriptPubKey.addresses && scriptPubKey.addresses[0]);

        if (outputAddress) {
          const outputValue = parseFloat(output.value) || 0;

          if (ownedAddressesHashmap[outputAddress]) {
            // Output to our wallet (could be change)
            totalOutputsToOurWallet += outputValue;

          } else {
            // Output to external address
            totalExternalOutputs += outputValue;

          }
        }
      }

      // Determine transaction type and value
      if (totalInputsFromOurWallet > 0) {
        // This is an outgoing transaction (we spent some coins)
        // Calculate the total amount spent including fees
        const totalSpent = totalInputsFromOurWallet - totalOutputsToOurWallet;

        // The network fee is the difference between inputs and all outputs
        const networkFee = totalInputsFromOurWallet - (totalOutputsToOurWallet + totalExternalOutputs);

        // Set transaction value as negative (money sent)
        // Multiply by 100000000 to match UI display expectations
        processedTx.value = -totalSpent * 100000000;

      } else if (totalOutputsToOurWallet > 0) {
        // This is an incoming transaction (we received coins)
        // Multiply by 100000000 to match UI display expectations
        processedTx.value = totalOutputsToOurWallet * 100000000;

      }

      ret.push(processedTx);
    }

    // Deduplication
    const usedTxIds = {}
    const ret2 = []
    for (const tx of ret) {
      if (!usedTxIds[tx.txid]) ret2.push(tx)
      usedTxIds[tx.txid] = 1
    }

    return ret2.sort(function (a, b) {
      return b.received - a.received
    })
  }

  /**
   *
   * @param address {string} Address that belongs to this wallet
   * @returns {Buffer|boolean} Either buffer with pubkey or false
   */
  _getPubkeyByAddress(address) {
    for (let c = 0; c < this.next_free_address_index + this.gap_limit; c++) {
      if (this._getExternalAddressByIndex(c) === address)
        return this._getNodePubkeyByIndex(0, c);
    }

    for (
      let c = 0;
      c < this.next_free_change_address_index + this.gap_limit;
      c++
    ) {
      if (this._getInternalAddressByIndex(c) === address)
        return this._getNodePubkeyByIndex(1, c);
    }

    return false;
  }

  _getDerivationPathByAddress(address, BIP = 44) {
    const path = `m/${BIP}'/2'/0'`;
    for (let c = 0; c < this.next_free_address_index + this.gap_limit; c++) {
      if (this._getExternalAddressByIndex(c) === address)
        return path + "/0/" + c;
    }
    for (
      let c = 0;
      c < this.next_free_change_address_index + this.gap_limit;
      c++
    ) {
      if (this._getInternalAddressByIndex(c) === address)
        return path + "/1/" + c;
    }

    return false;
  }

  _getNodePubkeyByIndex(node, index) {

    //const xpub = this.constructor._zpubToXpub(this.getXpub());
    index = index * 1; // cast to int

    // if (node === 0 && !this._node0) {
    if (node === 0) {
      //const xpub = this.constructor._zpubToXpub(this.getXpub());
      const xpub = this.getXpub();
      const hdNode = bip32Instance.fromBase58(xpub, Marscoin.mainnet);
      //const hdNode = bip32Instance.fromBase58(this.xpub, Marscoin.mainnet);
      //const hdNode = bip32.fromBase58(xpub);
      //const hdNode = HDNode.fromBase58(xpub, Marscoin.mainnet);
      this._node0 = hdNode.derive(node);
    }

    // if (node === 1 && !this._node1) {
    if (node === 1) {
      //const xpub = this.constructor._zpubToXpu
      const xpub = this.getXpub();
      const hdNode = bip32Instance.fromBase58(xpub, Marscoin.mainnet);
      // const hdNode = HDNode.fromBase58(xpub, Marscoin.mainnet)

      this._node1 = hdNode.derive(node);
    }

    if (node === 0) {
      var temp = this._node0.derive(index).publicKey;
      // console.log("-- publicKey node0: " + temp);
      return temp;
    }

    if (node === 1) {
      var temp = this._node1.derive(index).publicKey;
      // console.log("-- publicKey node1: " + temp);
      return temp;
    }
  }

  getPublicKeyFromXpub(xpubString, index = 0) {
    try {
      const network = Marscoin.mainnet;
      const node = bip32Instance.fromBase58(xpubString, network);
      const child = node.derive(index);

      return child.publicKey.toString('hex');
    } catch (error) {
      console.error("Failed to derive public key:", error.message);
      return null;
    }
  }

  // Not happy w/ having to fetch txhex after, need to add it while parsing tx
  async createTransaction(
    utxos,
    targets,
    feeRate,
    changeAddress,
    sequence,
    skipSigning = false,
    masterFingerprint,
    message = null,
    pqOptions = {},
  ) {
    // Fee estimates and the preview already use atomic units (zubrins) per
    // byte. Keep those units through selection and signing.
    if (message) {
      const data = Buffer.from(message, 'utf8');
      if (data.length > 80) throw new Error('The citizenship record is too large for a transaction.');
      const embed = bitcoin.payments.embed({ data: [data] });
      targets = [...targets, { script: embed.output, value: 0 }];
    }

    if (targets.length === 0) throw new Error("No destination provided");

    const hasPQInput = (utxos || []).some(u => u && pq.isP2WPQHAddress(u.address));
    const hasPQTarget = (targets || []).some(
      t => (t.address && pq.isP2WPQHAddress(t.address)) || (t.script && pq.isP2WPQHScript(t.script)),
    );
    const hasPQChange = pq.isP2WPQHAddress(changeAddress);

    // Pre-activation safety guard (Core audit H2 / M2 parity): refuse creating or
    // signing any P2WPQH inputs or outputs prior to H_pq (+6 block safety margin).
    if ((hasPQInput || hasPQTarget || hasPQChange) && !this.isPQActive(pqOptions.tipHeight)) {
      throw new Error(
        `Post-quantum (mars1z...) transactions are disabled until witness v2 activates at block ${pq.MAINNET_PQ_ACTIVATION_HEIGHT.toLocaleString()} (+${pq.MAINNET_PQ_REORG_MARGIN} block safety margin).`,
      );
    }

    // Mandatory quantum-safe change when spending any P2WPQH coin
    if (hasPQInput && !pqOptions.exactSweep && !hasPQChange) {
      throw new Error('Spending quantum-safe (mars1z...) coins requires a quantum-safe (mars1z...) change address.');
    }

    // Weight-aware P2WPQH spending path (pure PQ or mixed legacy + PQ inputs)
    if (hasPQInput) {
      return this._createPQTransaction(utxos, targets, feeRate, changeAddress, sequence, skipSigning);
    }

    let inputs, outputs, fee;
    if (pqOptions.exactSweep) {
      // Exact pre-planned sweep (e.g. legacy-to-mars1z migration batch)
      for (const target of targets) {
        if (!target.script && !this.isAddressValid(target.address)) {
          throw new Error('The destination is not a valid Marscoin address.');
        }
      }
      inputs = [...utxos];
      outputs = targets.map(t => ({ ...t }));
      const totalIn = inputs.reduce((s, u) => s + u.value, 0);
      const totalOut = outputs.reduce((s, o) => s + o.value, 0);
      fee = totalIn - totalOut;
      if (fee < 0) throw new Error('Not enough balance');
    } else {
      ({ inputs, outputs, fee } = this.coinselect(
        utxos,
        targets,
        feeRate,
        changeAddress,
      ));
    }

    sequence = sequence || AbstractHDElectrumWallet.defaultRBFSequence;
    let psbt = new bitcoin.Psbt({ network: Marscoin.mainnet });
    let c = 0;
    const keypairs = [];
    const values = {};
    const hexes = [];

    psbt.setVersion(hasPQTarget || hasPQChange ? 2 : 1);

    // The fee will be around 0.02 MARS
    // 5000 sat/v
    psbt.setMaximumFeeRate(100000);

    for (const t of inputs) {
      hexes.push(await this.getTxHex(t.txId));
    }

    inputs.forEach((input) => {

      let keyPair;
      if (!skipSigning) {
        keyPair = bitcoin.ECPair.fromWIF(
          this._getWifForAddress(input.address),
          Marscoin.mainnet
        );
        keypairs[c] = keyPair;
      }
      values[c] = input.value;

      if (!skipSigning) {
        if (!input.address || !this._getWifForAddress(input.address))
          throw new Error("Internal error: no address or WIF to sign input");
      }

      let masterFingerprintBuffer;
      if (masterFingerprint) {
        let masterFingerprintHex = Number(masterFingerprint).toString(16);
        if (masterFingerprintHex.length < 8)
          masterFingerprintHex = "0" + masterFingerprintHex;
        const hexBuffer = Buffer.from(masterFingerprintHex, "hex");
        masterFingerprintBuffer = Buffer.from(hexBuffer).reverse();
      } else {
        masterFingerprintBuffer = Buffer.from([0x00, 0x00, 0x00, 0x00]);
      }

      psbt = this._addPsbtInput(
        psbt,
        input,
        hexes[c],
        sequence,
        masterFingerprintBuffer
      );
      c++;

    });

    outputs.forEach(output => {
      if (output.script) {
        psbt.addOutput({ script: output.script, value: output.value });
      } else {
        if (!output.address) output.address = changeAddress;
        // Pass explicit scriptPubKey so Bech32m witness v2 (mars1z...) works on bitcoinjs-lib v5
        const script = pq.marsAddressToOutputScript(output.address, Marscoin.mainnet);
        psbt.addOutput({ script, value: output.value });
      }
    });

    if (!skipSigning) {
      for (let cc = 0; cc < c; cc++) {
        psbt.signInput(cc, keypairs[cc]);
      }
    }

    let tx;
    if (!skipSigning) {
      tx = psbt.finalizeAllInputs().extractTransaction();
    }

    return { tx, inputs, outputs, fee, psbt };
  }

  /**
   * Build and sign a version-2 SegWit transaction spending P2WPQH (SLH-DSA-SHA2-128s)
   * inputs (and optionally mixed legacy P2PKH inputs) with exact ~8,061 WU/input
   * weight accounting and mandatory PQ change.
   */
  async _createPQTransaction(utxos, targets, feeRate, changeAddress, sequence, skipSigning = false) {
    if (!this.isAddressValid(changeAddress)) throw new Error('A valid Marscoin change address is required.');
    if (!Number.isFinite(feeRate) || feeRate < 1) throw new Error('Enter a valid fee rate in zubrins per byte.');
    for (const target of targets) {
      if (!target.script && !this.isAddressValid(target.address)) {
        throw new Error('The destination is not a valid Marscoin address.');
      }
    }
    if (utxos.some(u => !Number.isSafeInteger(u.value) || u.value <= 0)) {
      throw new Error('Refresh the wallet before sending.');
    }

    const rate = Math.ceil(feeRate);
    const seq = sequence || AbstractHDElectrumWallet.defaultRBFSequence;
    const inputWeightOf = u => (pq.isP2WPQHAddress(u.address) ? pq.P2WPQH_INPUT_WEIGHT_EST : 148 * 4);
    const outputWeightOf = o => {
      const spk = o.script ? Buffer.from(o.script) : pq.marsAddressToOutputScript(o.address, Marscoin.mainnet);
      return (8 + 1 + spk.length) * 4;
    };

    const spendMax = targets.some(t => !('value' in t));
    const fixedOutTotal = targets.reduce((s, t) => s + (Number.isSafeInteger(t.value) ? t.value : 0), 0);
    const baseOutWeight = targets.reduce((s, t) => s + outputWeightOf(t), 0);
    const changeOutWeight = outputWeightOf({ address: changeAddress });
    const pqDust = pq.p2wpqhEconomicDustSats(rate * 1000);

    // Select inputs (largest first for minimal SLH-DSA witness overhead)
    const sorted = [...utxos].sort((a, b) => b.value - a.value);
    const selected = [];
    let selectedVal = 0;
    let selectedInWeight = 0;

    if (spendMax) {
      for (const u of sorted) {
        const w = inputWeightOf(u);
        if (selected.length > 0 && 48 + selectedInWeight + w + baseOutWeight > pq.MAX_STANDARD_TX_WEIGHT) break;
        selected.push(u);
        selectedVal += u.value;
        selectedInWeight += w;
      }
    } else {
      for (const u of sorted) {
        const w = inputWeightOf(u);
        selected.push(u);
        selectedVal += u.value;
        selectedInWeight += w;
        const estWeightWithChange = 48 + selectedInWeight + baseOutWeight + changeOutWeight;
        const estFee = Math.ceil((Math.ceil(estWeightWithChange / 4)) * rate);
        if (selectedVal >= fixedOutTotal + estFee) break;
      }
    }

    const txOutputs = [];
    let fee = 0;
    if (spendMax) {
      const estWeight = 48 + selectedInWeight + baseOutWeight;
      if (estWeight > pq.MAX_STANDARD_TX_WEIGHT) {
        throw new Error(`Transaction weight (${estWeight} WU) exceeds standard limit (${pq.MAX_STANDARD_TX_WEIGHT} WU).`);
      }
      fee = Math.ceil((Math.ceil(estWeight / 4)) * rate);
      const maxVal = selectedVal - fixedOutTotal - fee;
      if (maxVal <= 546) throw new Error('Not enough balance');
      for (const t of targets) {
        txOutputs.push({ ...t, value: 'value' in t ? t.value : maxVal });
      }
    } else {
      const weightNoChange = 48 + selectedInWeight + baseOutWeight;
      const weightWithChange = weightNoChange + changeOutWeight;
      const feeWithChange = Math.ceil((Math.ceil(weightWithChange / 4)) * rate);
      const changeVal = selectedVal - fixedOutTotal - feeWithChange;
      if (changeVal >= pqDust) {
        if (weightWithChange > pq.MAX_STANDARD_TX_WEIGHT) {
          throw new Error(`Transaction weight (${weightWithChange} WU) exceeds standard limit (${pq.MAX_STANDARD_TX_WEIGHT} WU).`);
        }
        fee = feeWithChange;
        for (const t of targets) txOutputs.push({ ...t });
        txOutputs.push({ address: changeAddress, value: changeVal });
      } else {
        const feeNoChange = Math.ceil((Math.ceil(weightNoChange / 4)) * rate);
        if (selectedVal < fixedOutTotal + feeNoChange) throw new Error('Not enough balance');
        if (weightNoChange > pq.MAX_STANDARD_TX_WEIGHT) {
          throw new Error(`Transaction weight (${weightNoChange} WU) exceeds standard limit (${pq.MAX_STANDARD_TX_WEIGHT} WU).`);
        }
        fee = selectedVal - fixedOutTotal;
        for (const t of targets) txOutputs.push({ ...t });
      }
    }

    const tx = new bitcoin.Transaction();
    tx.version = 2;
    const spentOutputs = [];
    for (const inp of selected) {
      const txidHex = inp.txId || inp.txid;
      tx.addInput(Buffer.from(txidHex, 'hex').reverse(), inp.vout, seq);
      spentOutputs.push({
        value: inp.value,
        script: pq.marsAddressToOutputScript(inp.address, Marscoin.mainnet),
      });
    }
    for (const out of txOutputs) {
      const spk = out.script ? Buffer.from(out.script) : pq.marsAddressToOutputScript(out.address, Marscoin.mainnet);
      tx.addOutput(spk, out.value);
    }

    if (!skipSigning) {
      for (let i = 0; i < selected.length; i++) {
        const inp = selected[i];
        if (pq.isP2WPQHAddress(inp.address)) {
          const signer = this._derivePQSignerForAddress(inp.address);
          pq.signP2WPQHInput(tx, i, spentOutputs, signer);
        } else {
          const keyPair = bitcoin.ECPair.fromWIF(this._getWifForAddress(inp.address), Marscoin.mainnet);
          const sighash = tx.hashForSignature(i, spentOutputs[i].script, bitcoin.Transaction.SIGHASH_ALL);
          const sig = bitcoin.script.signature.encode(keyPair.sign(sighash), bitcoin.Transaction.SIGHASH_ALL);
          const scriptSig = bitcoin.payments.p2pkh({ pubkey: keyPair.publicKey, signature: sig, network: Marscoin.mainnet }).input;
          tx.setInputScript(i, scriptSig);
        }
      }
    }

    return { tx, inputs: selected, outputs: txOutputs, fee, psbt: null };
  }

  async getTxHex(adr) {
    const resp = await MARSConnection.getTxHex(adr);
    //console.log(resp);
    return resp;
  }

  _addPsbtInput = (psbt, input, txHex, sequence, masterFingerprintBuffer) => {

    const pubkey = this._getPubkeyByAddress(input.address);

    const path = this._getDerivationPathByAddress(input.address);

    const p2wpkh = bitcoin.payments.p2pkh({
      pubkey: pubkey,
      network: Marscoin.mainnet,
    });

    psbt.addInput({
      hash: input.txId,
      index: input.vout,
      sequence,
      // bip32Derivation: [
      //   {
      //     masterFingerprint: masterFingerprintBuffer,
      //     path,
      //     pubkey,
      //   },
      // ],
      nonWitnessUtxo: Buffer.from(txHex, "hex"),
    });

    return psbt;
  };

  /**
   * Broadcast txhex. Can throw an exception if failed
   *
   * @param {String} txhex
   * @returns {Promise<boolean>}
   */
  async broadcastTx(txhex) {

    const broadcast = await MARSConnection.broadcastV2(txhex);
    const ok =
      typeof broadcast === "string" &&
      (broadcast.indexOf("successfully") !== -1 || broadcast.length === 64);
    if (ok) {
      this._advanceChangeHighWaterFromTxHex(txhex);
    }
    return ok;
  }

  static _getTransactionsFromHistories(histories) {
    const txs = [];
    for (const history of Object.values(histories)) {
      for (const tx of history) {
        txs.push(tx);
      }
    }
    return txs;
  }

  async _binarySearchIterationForInternalAddress(index) {
    const gerenateChunkAddresses = (chunkNum) => {
      const ret = [];
      for (
        let c = this.gap_limit * chunkNum;
        c < this.gap_limit * (chunkNum + 1);
        c++
      ) {
        ret.push(this._getInternalAddressByIndex(c));
      }
      return ret;
    };

    let lastChunkWithUsedAddressesNum = null;
    let lastHistoriesWithUsedAddresses = null;
    for (let c = 0; c < Math.round(index / this.gap_limit); c++) {
      const histories = await MARSConnection.multiGetHistoryByAddress(
        gerenateChunkAddresses(c)
      );
      if (
        this.constructor._getTransactionsFromHistories(histories).length > 0
      ) {
        // in this particular chunk we have used addresses
        lastChunkWithUsedAddressesNum = c;
        lastHistoriesWithUsedAddresses = histories;
      } else {
        // empty chunk. no sense searching more chunks
        break;
      }
    }

    let lastUsedIndex = 0;

    if (lastHistoriesWithUsedAddresses) {
      // now searching for last used address in batch lastChunkWithUsedAddressesNum
      for (
        let c = lastChunkWithUsedAddressesNum * this.gap_limit;
        c < lastChunkWithUsedAddressesNum * this.gap_limit + this.gap_limit;
        c++
      ) {
        const address = this._getInternalAddressByIndex(c);
        if (
          lastHistoriesWithUsedAddresses[address] &&
          lastHistoriesWithUsedAddresses[address].length > 0
        ) {
          lastUsedIndex = Math.max(c, lastUsedIndex) + 1; // point to next, which is supposed to be unsued
        }
      }
    }
    return lastUsedIndex;
  }

  async _binarySearchIterationForExternalAddress(index) {
    const gerenateChunkAddresses = (chunkNum) => {
      const ret = [];
      for (
        let c = this.gap_limit * chunkNum;
        c < this.gap_limit * (chunkNum + 1);
        c++
      ) {
        ret.push(this._getExternalAddressByIndex(c));
      }
      return ret;
    };

    let lastChunkWithUsedAddressesNum = null;
    let lastHistoriesWithUsedAddresses = null;
    for (let c = 0; c < Math.round(index / this.gap_limit); c++) {
      const histories = await MARSConnection.multiGetHistoryByAddress(
        gerenateChunkAddresses(c)
      );
      if (
        this.constructor._getTransactionsFromHistories(histories).length > 0
      ) {
        // in this particular chunk we have used addresses
        lastChunkWithUsedAddressesNum = c;
        lastHistoriesWithUsedAddresses = histories;
      } else {
        // empty chunk. no sense searching more chunks
        break;
      }
    }

    let lastUsedIndex = 0;

    if (lastHistoriesWithUsedAddresses) {
      // now searching for last used address in batch lastChunkWithUsedAddressesNum
      for (
        let c = lastChunkWithUsedAddressesNum * this.gap_limit;
        c < lastChunkWithUsedAddressesNum * this.gap_limit + this.gap_limit;
        c++
      ) {
        const address = this._getExternalAddressByIndex(c);
        if (
          lastHistoriesWithUsedAddresses[address] &&
          lastHistoriesWithUsedAddresses[address].length > 0
        ) {
          lastUsedIndex = Math.max(c, lastUsedIndex) + 1; // point to next, which is supposed to be unsued
        }
      }
    }

    return lastUsedIndex;
  }
}
