import { marsAlert } from '../../components/MarsDialog';
import BigNumber from 'bignumber.js';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { EXCHANGE_RATES_STORAGE_KEY } from '../../blue_modules/currency';
import { encodeMarsPaymentURI } from '../../blue_modules/mars-payment-uri';
import React, { useCallback, useContext, useEffect, useRef, useState } from 'react';
import {
  BackHandler,
  InteractionManager,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
  Text
} from 'react-native';
import { useNavigation, useRoute, useFocusEffect } from '@react-navigation/native';
import LottieView from "lottie-react-native"
import Share from 'react-native-share';
import QRCodeComponent from '../../components/QRCodeComponent';
import {
  BlueLoading,
  BlueCopyTextToClipboard,
  BlueButtonLink,
  BlueText,
  BlueSpacing20,
  BlueAlertWalletExportReminder,
  BlueCard,
  BlueSpacing40,
} from '../../BlueComponents';
import navigationStyle from '../../components/navigationStyle';
import BottomModal from '../../components/BottomModal';
import { Chain, BitcoinUnit } from '../../models/bitcoinUnits';
import HandoffComponent from '../../components/handoff';
import AmountInput from '../../components/AmountInput';
import DeeplinkSchemaMatch from '../../class/deeplink-schema-match';
import loc, { formatBalance } from '../../loc';
import { BlueStorageContext } from '../../blue_modules/storage-context';
import Notifications from '../../blue_modules/notifications';
import { TransactionPendingIconBig } from '../../components/TransactionPendingIconBig';
import { SuccessView } from '../send/success';
import { useTheme } from '../../components/themes';
import Button from '../../components/Button';
import triggerHapticFeedback, { HapticFeedbackTypes } from '../../blue_modules/hapticFeedback';
import { fiatToBTC, satoshiToBTC } from '../../blue_modules/currency';

import * as MARSConnection from "../../blue_modules/MARSConnection"


const ReceiveDetails = () => {
  const { walletID, address } = useRoute().params;

  const { wallets, saveToDisk, sleep, isElectrumDisabled, fetchAndSaveWalletTransactions } = useContext(BlueStorageContext);
  const wallet = wallets.find(w => w.getID() === walletID);
  const [customLabel, setCustomLabel] = useState();
  const [marsRate, setMarsRate] = useState(null);
  useEffect(() => {
    AsyncStorage.getItem(EXCHANGE_RATES_STORAGE_KEY).then(value => {
      const rate = Number(JSON.parse(value || '{}').MARS_USD);
      if (Number.isFinite(rate) && rate > 0) setMarsRate(rate);
    }).catch(() => {});
  }, []);
  const [customAmount, setCustomAmount] = useState();
  const [customAmountAtomic, setCustomAmountAtomic] = useState();
  const [customUnit, setCustomUnit] = useState(BitcoinUnit.MARS);
  const [bip21encoded, setBip21encoded] = useState();
  const [isCustom, setIsCustom] = useState(false);
  const [isCustomModalVisible, setIsCustomModalVisible] = useState(false);
  const [showPendingBalance, setShowPendingBalance] = useState(false);
  const [showConfirmedBalance, setShowConfirmedBalance] = useState(false);
  const [showAddress, setShowAddress] = useState(false);
  const { navigate, goBack, setParams } = useNavigation();
  const { colors } = useTheme();
  const [intervalMs, setIntervalMs] = useState(5000);
  const [eta, setEta] = useState('');
  const [initialConfirmed, setInitialConfirmed] = useState(0);
  const [initialUnconfirmed, setInitialUnconfirmed] = useState(0);
  const [displayBalance, setDisplayBalance] = useState('');
  const fetchAddressInterval = useRef();
  const stylesHook = StyleSheet.create({
    modalContent: {
      backgroundColor: colors.modal,
      borderTopColor: colors.foregroundColor,
      borderWidth: colors.borderWidth,
    },
    customAmount: {
      borderColor: colors.formBorder,
      borderBottomColor: colors.formBorder,
      backgroundColor: colors.inputBackgroundColor,
    },
    customAmountText: {
      color: colors.foregroundColor,
    },
    root: {
      backgroundColor: colors.elevated,
    },
    rootBackgroundColor: {
      backgroundColor: colors.elevated,
    },
    amount: {
      color: colors.foregroundColor,
    },
    label: {
      color: colors.foregroundColor,
    },
    modalButton: {
      backgroundColor: colors.modalButton,
    },
  });

  useEffect(() => {
    if (showConfirmedBalance) {
      triggerHapticFeedback(HapticFeedbackTypes.NotificationSuccess);
    }
  }, [showConfirmedBalance]);

  const MarscoinSymbol = () => (
    <View style={stylesM.container}>
      <Text style={stylesM.text}>M</Text>
      <View style={stylesM.line} />
    </View>
  );
  const stylesM = StyleSheet.create({
    container: {
      height: 36,
      //backgroundColor: 'green'
    },
    text: {
      fontSize: 36,
      fontWeight: '700',
      fontFamily: 'ChakraPetch-Bold', 
      color: 'white'
    },
    line: {
      position: 'absolute',
      top: 3, // Adjust top as needed
      left: 2,
      right: 2,
      height: 4,
      backgroundColor: 'white',
    },
  });

  // re-fetching address balance periodically
  useEffect(() => {


    if (fetchAddressInterval.current) {
      // interval already exists, lets cleanup it and recreate, so theres no duplicate intervals
      clearInterval(fetchAddressInterval.current);
      fetchAddressInterval.current = undefined;
    }

    fetchAddressInterval.current = setInterval(async () => {
      try {
        const decoded = DeeplinkSchemaMatch.bip21decode(bip21encoded);
        const address2use = address || decoded.address;
        if (!address2use) return;

        const balance = await MARSConnection.getBalanceByAddress(address2use);



        if (balance.unconfirmed > 0) {
          if (initialConfirmed === 0 && initialUnconfirmed === 0) {
            // saving initial values for later (when tx gets confirmed)
            setInitialConfirmed(balance.confirmed);
            setInitialUnconfirmed(balance.unconfirmed);
            setIntervalMs(25000);
            triggerHapticFeedback(HapticFeedbackTypes.ImpactHeavy);
          }

          const txs = await MARSConnection.getMempoolTransactionsByAddress(address2use);
          const tx = txs.pop();
          if (tx) {
            const rez = await MARSConnection.multiGetTransactionByTxid([tx.tx_hash], 10, true);
            if (rez && rez[tx.tx_hash] && rez[tx.tx_hash].vsize) {
              const satPerVbyte = Math.round(tx.fee / rez[tx.tx_hash].vsize);
              const fees = await MARSConnection.estimateFees();
              if (satPerVbyte >= fees.fast) {
                setEta(loc.formatString(loc.transactions.eta_10m));
              }
              if (satPerVbyte >= fees.medium && satPerVbyte < fees.fast) {
                setEta(loc.formatString(loc.transactions.eta_3h));
              }
              if (satPerVbyte < fees.medium) {
                setEta(loc.formatString(loc.transactions.eta_1d));
              }
            }
          }

          setDisplayBalance(
            loc.formatString(loc.transactions.pending_with_amount, {
              amt1: formatBalance(balance.unconfirmed, BitcoinUnit.LOCAL_CURRENCY, true).toString(),
              amt2: formatBalance(balance.unconfirmed, BitcoinUnit.BTC, true).toString(),
            }),
          );
          setShowPendingBalance(true);
          setShowAddress(false);
        } else if (balance.unconfirmed === 0 && initialUnconfirmed !== 0) {
          // now, handling a case when unconfirmed == 0, but in past it wasnt (i.e. it changed while user was
          // staring at the screen)

          const balanceToShow = balance.confirmed - initialConfirmed;

          if (balanceToShow > 0) {
            // address has actually more coins then initially, so we definately gained something
            setShowConfirmedBalance(true);
            setShowPendingBalance(false);
            setShowAddress(false);

            clearInterval(fetchAddressInterval.current);
            fetchAddressInterval.current = undefined;

            setDisplayBalance(
              loc.formatString(loc.transactions.received_with_amount, {
                amt1: formatBalance(balanceToShow, BitcoinUnit.LOCAL_CURRENCY, true).toString(),
                amt2: formatBalance(balanceToShow, BitcoinUnit.BTC, true).toString(),
              }),
            );

            fetchAndSaveWalletTransactions(walletID);
          } else {
            // rare case, but probable. transaction evicted from mempool (maybe cancelled by the sender)
            setShowConfirmedBalance(false);
            setShowPendingBalance(false);
            setShowAddress(true);
          }
        }
      } catch (error) {

      }
    }, intervalMs);
  }, [bip21encoded, address, initialConfirmed, initialUnconfirmed, intervalMs, fetchAndSaveWalletTransactions, walletID]);

  const renderConfirmedBalance = () => {
    return (
      <ScrollView style={stylesHook.rootBackgroundColors} centerContent keyboardShouldPersistTaps="always">
        <View style={styles.scrollBody}>
          {isCustom && (
            <>
              <BlueText style={[styles.label, stylesHook.label]} numberOfLines={1}>
                {customLabel}
              </BlueText>
            </>
          )}
          <SuccessView />
          <BlueText style={[styles.label, stylesHook.label]} numberOfLines={1}>
            {displayBalance}
          </BlueText>
        </View>
      </ScrollView>
    );
  };

  const renderPendingBalance = () => {
    return (
      <ScrollView contentContainerStyle={stylesHook.rootBackgroundColor} centerContent keyboardShouldPersistTaps="always">
        <View style={styles.scrollBody}>
          {isCustom && (
            <>
              <BlueText style={[styles.label, stylesHook.label]} numberOfLines={1}>
                {customLabel}
              </BlueText>
            </>
          )}
          <TransactionPendingIconBig />
          <BlueSpacing40 />
          <BlueText style={[styles.label, stylesHook.label]} numberOfLines={1}>
            {displayBalance}
          </BlueText>
          <BlueText style={[styles.label, stylesHook.label]} numberOfLines={1}>
            {eta}
          </BlueText>
        </View>
      </ScrollView>
    );
  };

  const handleBackButton = () => {
    goBack(null);
    return true;
  };

  useEffect(() => {
    BackHandler.addEventListener('hardwareBackPress', handleBackButton);

    return () => {
      BackHandler.removeEventListener('hardwareBackPress', handleBackButton);
      clearInterval(fetchAddressInterval.current);
      fetchAddressInterval.current = undefined;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const renderReceiveDetails = () => {
    return (
      <ScrollView contentContainerStyle={[styles.root, stylesHook.root]} keyboardShouldPersistTaps="always">
        <View style={styles.scrollBody}>
            {isCustom && (
              <>
                {getDisplayAmount() && (
                  <View style ={{flexDirection:'row'}}>
                  <BlueText testID="CustomAmountText" style={[styles.amount, stylesHook.amount]} numberOfLines={1}>
                    {getDisplayAmount()}
                  </BlueText>
                  <MarscoinSymbol/>
                  </View>
                )}
                {customLabel?.length > 0 && (
                  <BlueText testID="CustomAmountDescriptionText" style={[styles.label, stylesHook.label]} numberOfLines={1}>
                    {customLabel}
                  </BlueText>
                )}
              </>
            )}
            <QRCodeComponent value={bip21encoded} />
            {/* <BlueCopyTextToClipboard text={isCustom ? bip21encoded : address} /> */}
            <BlueCopyTextToClipboard text={address} value={isCustom ? bip21encoded : address} />

        </View>
        <View style={styles.share}>
          <BlueCard>
            <BlueButtonLink
              style={styles.link}
              testID="SetCustomAmountButton"
              title={loc.receive.details_setAmount}
              onPress={showCustomAmountModal}
            />
            <Button onPress={handleShareButtonPressed} title={loc.receive.details_share} />
            <BlueButtonLink title="Enable payment alerts" onPress={() => Notifications.tryToObtainPermissions()} />
          </BlueCard>
        </View>
        {renderCustomAmountModal()}
      </ScrollView>
    );
  };

  const obtainWalletAddress = useCallback(async () => {

    wallet.setUserHasSavedExport(true);
    await saveToDisk();
    
    let newAddress;
  
    if (address) {
      // Explicit address requested (e.g., civic identity fee-dust top-up).
      newAddress = address;
      setAddressBIP21Encoded(address);
      Notifications.majorTomToGroundControl([address], [], []);
    } else if (wallet.civic) {
      // WO-003: Never expose the pinned civic identity address (index 0) as a
      // general-purpose receiving address; derive a fresh address at index >= 1.
      try {
        if (!isElectrumDisabled && typeof wallet.getSavingsReceiveAddressAsync === 'function') {
          newAddress = await Promise.race([wallet.getSavingsReceiveAddressAsync(), sleep(5000)]);
        }
      } catch (_) {}
      if (newAddress === undefined) {
        const fallbackIdx = Math.max(1, wallet.getNextFreeAddressIndex ? wallet.getNextFreeAddressIndex() : 1);
        newAddress = wallet._getExternalAddressByIndex(fallbackIdx);
      } else {
        saveToDisk();
      }
    } else {
      // Default logic for non-Civic wallets
      if (wallet.chain === Chain.ONCHAIN) {
        try {
          if (!isElectrumDisabled) newAddress = await Promise.race([wallet.getAddressAsync(), sleep(5000)]);
        } catch (_) {}
        if (newAddress === undefined) {
          // Fallback logic
          console.warn('either sleep expired or getAddressAsync threw an exception');
          newAddress = wallet._getExternalAddressByIndex(wallet.getNextFreeAddressIndex());
        } else {
          saveToDisk(); // caching whatever getAddressAsync() generated internally
        }
      } else if (wallet.chain === Chain.OFFCHAIN) {
        try {
          await Promise.race([wallet.getAddressAsync(), sleep(1000)]);
          newAddress = wallet.getAddress();
        } catch (_) {}
        if (newAddress === undefined) {
          // Fallback logic
          console.warn('either sleep expired or getAddressAsync threw an exception');
          newAddress = wallet.getAddress();
        } else {
          saveToDisk(); // caching whatever getAddressAsync() generated internally
        }
      }
    }
  
    setAddressBIP21Encoded(newAddress);
    Notifications.majorTomToGroundControl([newAddress], [], []);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  

  const setAddressBIP21Encoded = addr => {
    const newBip21encoded = encodeMarsPaymentURI(addr);
    setParams({ address: addr });
    setBip21encoded(newBip21encoded);
    setShowAddress(true);
  };

  useFocusEffect(
    useCallback(() => {
      const task = InteractionManager.runAfterInteractions(async () => {
        if (wallet) {
          if (!wallet.getUserHasSavedExport()) {
            BlueAlertWalletExportReminder({
              onSuccess: obtainWalletAddress,
              onFailure: () => {
                goBack();
                navigate('WalletExportRoot', {
                  screen: 'WalletExport',
                  params: {
                    walletID: wallet.getID(),
                  },
                });
              },
            });
          } else {
            obtainWalletAddress();
          }
        } else if (!wallet && address) {
          setAddressBIP21Encoded(address);
        }
      });
      return () => {
        task.cancel();
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [wallet]),
  );

  const dismissCustomAmountModal = () => {
    Keyboard.dismiss();
    setIsCustomModalVisible(false);
  };

  const showCustomAmountModal = () => {
    setIsCustomModalVisible(true);
  };

  const createCustomAmountAddress = () => {
    try {
      let amount = customAmount;
      if (customUnit === BitcoinUnit.ZUBRINS) {
        if (!/^\d+$/.test(String(customAmount))) throw new Error('Enter a whole number of zubrins.');
        amount = new BigNumber(customAmount).dividedBy(100000000).toFixed(8);
      } else if (customUnit === BitcoinUnit.LOCAL_CURRENCY) {
        if (!Number.isFinite(Number(marsRate)) || Number(marsRate) <= 0) throw new Error('The exchange rate is unavailable. Enter the amount in MARS.');
        amount = new BigNumber(customAmount).dividedBy(marsRate).toFixed(8);
      }
      if (customAmountAtomic !== undefined) amount = new BigNumber(customAmountAtomic).dividedBy(100000000).toFixed(8);
      const encoded = encodeMarsPaymentURI(address, { amount, label: customLabel });
      setBip21encoded(encoded);
      setIsCustom(true);
      setIsCustomModalVisible(false);
      setShowAddress(true);
    } catch (error) {
      marsAlert('Payment request', error.message);
    }
  };

  const renderCustomAmountModal = () => {
    return (
      <BottomModal isVisible={isCustomModalVisible} onClose={dismissCustomAmountModal}>
        <KeyboardAvoidingView enabled={!Platform.isPad} behavior={Platform.OS === 'ios' ? 'position' : null}>
          <View style={[styles.modalContent, stylesHook.modalContent]}>
            <AmountInput unit={customUnit} amount={customAmount || ''} onChangeText={value => { setCustomAmount(value); setCustomAmountAtomic(undefined); }} onAmountUnitChange={(unit, atomic) => { setCustomUnit(unit); setCustomAmountAtomic(atomic); }} />
            <View style={[styles.customAmount, stylesHook.customAmount]}>
              <TextInput
                onChangeText={setCustomLabel}
                placeholderTextColor="#81868e"
                placeholder={loc.receive.details_label}
                value={customLabel || ''}
                numberOfLines={1}
                style={[styles.customAmountText, stylesHook.customAmountText]}
                testID="CustomAmountDescription"
              />
            </View>
            <BlueSpacing20 />
            <View>
              <Button
                testID="CustomAmountSaveButton"
                style={[styles.modalButton, stylesHook.modalButton]}
                title={loc.receive.details_create}
                onPress={createCustomAmountAddress}
              />
              <BlueSpacing20 />
            </View>
            <BlueSpacing20 />
          </View>
        </KeyboardAvoidingView>
      </BottomModal>
    );
  };

  const handleShareButtonPressed = () => {
    Share.open({ message: bip21encoded }).catch(error => console.log(error));
  };

  /**
   * @returns {string} BTC amount, accounting for current `customUnit` and `customUnit`
   */
  const getDisplayAmount = () => {
    if (Number(customAmount) > 0) {
      switch (customUnit) {
        case BitcoinUnit.MARS:
          return parseFloat(customAmount).toString() + ' MARS';
        case BitcoinUnit.ZUBRINS:
          const marsAmount = new BigNumber(customAmount).dividedBy(100000000).toFixed(8);
          return marsAmount + ' MARS';
        case BitcoinUnit.LOCAL_CURRENCY:
          // Assuming marsRate is available
          const marsAmountFromFiat = new BigNumber(customAmount).dividedBy(marsRate).toFixed(8);
          return marsAmountFromFiat + ' MARS';
        default:
          return parseFloat(customAmount).toString() + '  ' ;
      }
    } else {
      return null;
    }
  };
  
  
  return (
    <View style={[styles.root, stylesHook.root]}>
      {address !== undefined && showAddress && (
        <HandoffComponent title={loc.send.details_address} type={HandoffComponent.activityTypes.ReceiveOnchain} userInfo={{ address }} />
      )}
      {showConfirmedBalance ? renderConfirmedBalance() : null}
      {showPendingBalance ? renderPendingBalance() : null}
      {showAddress ? renderReceiveDetails() : null}
      {!showAddress && !showPendingBalance && !showConfirmedBalance ? <BlueLoading /> : null}
    </View>
  );
};

const styles = StyleSheet.create({
  modalContent: {
    padding: 22,
    justifyContent: 'center',
    alignItems: 'center',
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    minHeight: 350,
    height: 350,
  },
  customAmount: {
    flexDirection: 'row',
    borderWidth: 1.0,
    borderBottomWidth: 0.5,
    minHeight: 44,
    height: 44,
    marginHorizontal: 20,
    alignItems: 'center',
    marginVertical: 8,
    borderRadius: 4,
  },
  root: {
    flexGrow: 1,
    justifyContent: 'space-between',
  },
  scrollBody: {
    marginTop: 32,
    flexGrow: 1,
    alignItems: 'center',
    paddingHorizontal: 16,
  },
  share: {
    //justifyContent: 'flex-end',
    //paddingVertical: 16,
    alignItems: 'center',
    marginBottom: 20,
  },
  link: {
    marginVertical: 16,
    paddingHorizontal: 32,
  },
  amount: {
    fontWeight: '600',
    fontSize: 36,
    textAlign: 'center',
    marginBottom: 10
  },
  label: {
    fontWeight: '600',
    textAlign: 'center',
    paddingBottom: 24,
  },
  modalButton: {
    paddingVertical: 14,
    paddingHorizontal: 70,
    maxWidth: '80%',
    borderRadius: 50,
    fontWeight: '700',
  },
  customAmountText: {
    flex: 1,
    marginHorizontal: 8,
    minHeight: 33,
  },
});

ReceiveDetails.navigationOptions = navigationStyle(
  {
    closeButton: true,
    headerBackVisible: false,
  },
  opts => ({ ...opts, title: loc.receive.header, statusBarStyle: 'light' }),
);

export default ReceiveDetails;
