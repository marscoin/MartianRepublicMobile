import React, { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useIsFocused, useNavigation, useRoute } from '@react-navigation/native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import axios from 'axios';
import { BlueStorageContext } from '../../blue_modules/storage-context';
import { feeAmountText } from '../../blue_modules/mars-fee-text';
import { isOlderFundsWallet } from '../../blue_modules/older-funds';
import { olderFundsNetwork, sweepFeeRate, yieldToScreen } from '../../blue_modules/older-funds-flow';
import { backupQuiz, ordinal } from '../../blue_modules/onboarding';
import { getCivicSession, getCivicToken } from '../../blue_modules/civic-api';
import { readCitizenshipDraft, saveCitizenshipDraft } from '../../blue_modules/citizenship-draft';
import { publishCitizenshipTransaction } from '../../blue_modules/citizenship-publication';
import { fetchMoveRequest, prepareMoveRequest } from '../../blue_modules/civic-move-records';
import { MOVED_LABEL, buildCoinMove, civicAddressOf, planCoinMoves, switchCivicWallet } from '../../blue_modules/wallet-move';
import { formatMars } from '../../blue_modules/swap/present';
import usePrivacy from '../../hooks/usePrivacy';
import { CivicButton, civicColors } from '../../components/CivicUi';
import { Copyable, Row } from '../swap/SwapUi';
import { SectionHeading, WorkspaceNotice, WorkspaceScreen, styles } from '../workspace/WorkspaceUi';
import { MarsElectrumWallet } from './mars-wallet';

const MARSConnection = require('../../blue_modules/MARSConnection');

// A move in progress survives the app closing: which wallets, and which
// on-chain request is waiting for approval. Nothing secret is kept here.
const PENDING_KEY = 'walletMove.pending';
const NEW_LABEL = 'NEW WALLET';
const POLL_MS = 30000;

const readPending = async () => {
  try {
    return JSON.parse((await AsyncStorage.getItem(PENDING_KEY)) || 'null');
  } catch (_) {
    return null;
  }
};
const writePending = value => AsyncStorage.setItem(PENDING_KEY, JSON.stringify(value));
const clearPending = () => AsyncStorage.removeItem(PENDING_KEY);

const explain = (error, fallback) => (error?.name === 'WalletMoveError' ? error.message : fallback);

export default function MoveWallet() {
  const navigation = useNavigation();
  const focused = useIsFocused();
  const { walletID } = useRoute().params || {};
  const { wallets, addWallet, saveToDisk } = useContext(BlueStorageContext);
  const oldWallet = (wallets || []).find(item => item.getID() === walletID) || null;
  const [pending, setPending] = useState(undefined);
  const newWallet = pending?.toWalletID ? (wallets || []).find(item => item.getID() === pending.toWalletID) || null : null;
  // A wallet that was civic before a switch on this phone still carries the
  // identity history the move records on-chain.
  const isCivic = !!(oldWallet?.civic || oldWallet?.movedFromCivic);
  const others = (wallets || []).filter(item => item !== oldWallet && isOlderFundsWallet(item));
  const [choosing, setChoosing] = useState(false);

  const [step, setStep] = useState('intro'); // intro, words, check, coins, identity, approvals, done
  const [error, setError] = useState('');
  const [working, setWorking] = useState('');
  const busy = useRef(false);

  // Resume a move that was started earlier for this wallet.
  useEffect(() => {
    readPending().then(saved => {
      const mine = saved && saved.fromWalletID === walletID ? saved : null;
      setPending(mine);
      if (mine?.stage) setStep(mine.stage);
    });
  }, [walletID]);

  const save = useCallback(
    async next => {
      const value = { ...(pending || {}), ...next, fromWalletID: walletID };
      setPending(value);
      await writePending(value);
      if (next.stage) setStep(next.stage);
    },
    [pending, walletID],
  );

  const guard = async (label, work) => {
    if (busy.current) return;
    busy.current = true;
    setWorking(label);
    setError('');
    try {
      await work();
    } finally {
      busy.current = false;
      setWorking('');
    }
  };

  // ------------------------------------------------------------ new wallet
  const createNewWallet = () =>
    guard('Creating your new wallet…', async () => {
      try {
        const wallet = new MarsElectrumWallet();
        await wallet.generate();
        wallet.setLabel(NEW_LABEL);
        addWallet(wallet);
        // Stored before the words are shown: what is written down must be what was saved.
        await saveToDisk();
        await save({ toWalletID: wallet.getID(), stage: 'words' });
      } catch (_) {
        setError('The new wallet could not be saved on this device. Make sure the phone is unlocked and has free space, then try again.');
      }
    });

  // ------------------------------------------------------------ the coins
  const [plan, setPlan] = useState(null);
  const [sent, setSent] = useState([]);
  const prepareCoins = () =>
    guard('Counting the coins in the old wallet…', async () => {
      try {
        await olderFundsNetwork();
        await oldWallet.fetchUtxo();
        await yieldToScreen();
        const feeRate = await sweepFeeRate();
        const next = planCoinMoves({ wallet: oldWallet, utxos: oldWallet.getUtxo(), destination: civicAddressOf(newWallet), feeRate });
        setPlan({ ...next, feeRate });
      } catch (e) {
        setError(explain(e, 'The old wallet’s coins could not be counted. Check your connection and try again.'));
      }
    });

  const moveCoins = () =>
    guard('Moving your coins…', async () => {
      const done = [...sent];
      try {
        for (const move of plan.moves.slice(done.length)) {
          await yieldToScreen();
          const built = await buildCoinMove({ wallet: oldWallet, move, destination: civicAddressOf(newWallet), feeRate: plan.feeRate });
          if (!(await oldWallet.broadcastTx(built.txHex))) throw new Error('broadcast');
          done.push(built);
          setSent([...done]);
        }
        await save({ stage: isCivic ? 'identity' : 'done', coinsMoved: true });
        if (!isCivic) await finishPlainMove();
      } catch (e) {
        setError(
          explain(
            e,
            done.length
              ? 'Some of the coins were sent; the rest could not be. Try again to send the rest.'
              : 'The coins could not be sent. Nothing left the old wallet. Try again.',
          ),
        );
      }
    });

  const finishPlainMove = async () => {
    oldWallet.setLabel(MOVED_LABEL);
    await saveToDisk();
    await clearPending();
  };

  // ------------------------------------------------------- the identity
  // The request is a chain record, MV_<cid>, sent from the new wallet, which
  // pays its fee. Citizens approve it from their own wallets; the Republic's
  // tracker applies it after the challenge window (docs/CIVIC_MOVE_SPEC.md).
  const draftKey = address => `${address}.civic-move`;
  const readDraft = address => readCitizenshipDraft(draftKey(address));
  const saveDraft = (address, changes) => saveCitizenshipDraft(draftKey(address), changes);
  const [feeReady, setFeeReady] = useState(null);

  const checkFee = () =>
    guard('Checking the new wallet…', async () => {
      try {
        await olderFundsNetwork();
        await newWallet.fetchUtxo();
        const address = civicAddressOf(newWallet);
        setFeeReady(newWallet.getUtxo().some(coin => coin.address === address));
      } catch (_) {
        setError('The new wallet could not be checked. Check your connection and try again.');
      }
    });

  const publishRequest = () =>
    guard('Publishing your move request…', async () => {
      try {
        await olderFundsNetwork();
        const feeRate = await sweepFeeRate();
        const publication = await prepareMoveRequest({
          oldWallet,
          newWallet,
          feeRate,
          readDraft,
          saveDraft,
          // Uploads are made with the identity this phone is signed in with.
          pin: async payload => {
            const token = await getCivicToken();
            const response = await axios.post(
              'https://martianrepublic.org/api/pinjson',
              { type: 'civic-move', payload: JSON.stringify(payload), address: getCivicSession().address },
              { headers: { Authorization: `Bearer ${token}` }, timeout: 90000 },
            );
            return response.data.Hash;
          },
        });
        const submitted = await publishCitizenshipTransaction({
          wallet: newWallet,
          publication,
          saveDraft,
          findTransaction: MARSConnection.getTxHex,
          fromNewWallet: true,
        });
        await save({ stage: 'approvals', requestTxid: submitted.txid });
      } catch (e) {
        setError(e?.message || 'The request could not be published. Try again.');
      }
    });

  const [request, setRequest] = useState(null);
  const checkRequest = useCallback(async () => {
    if (!pending?.requestTxid || !oldWallet || !newWallet) return;
    try {
      const current = await fetchMoveRequest({ txid: pending.requestTxid, get: axios.get });
      setRequest(current);
      if (current?.status === 'applied') {
        switchCivicWallet({ oldWallet, newWallet });
        await saveToDisk();
        await clearPending();
        setPending(null);
        setStep('done');
      }
    } catch (_) {
      // Not listed yet (the block is still coming) or offline: keep waiting.
    }
  }, [pending?.requestTxid, oldWallet, newWallet, saveToDisk]);

  useEffect(() => {
    if (step !== 'approvals' || !focused) return undefined;
    checkRequest();
    const timer = setInterval(checkRequest, POLL_MS);
    return () => clearInterval(timer);
  }, [step, focused, checkRequest]);

  const restart = async () => {
    await clearPending();
    setPending(null);
    setStep('intro');
  };

  // ---------------------------------------------------------------- views
  if (pending === undefined) {
    return (
      <WorkspaceScreen title="Move to a new wallet" eyebrow="MARTIAN REPUBLIC / WALLET">
        <ActivityIndicator color={civicColors.orange} />
      </WorkspaceScreen>
    );
  }
  if (!oldWallet || !isOlderFundsWallet(oldWallet)) {
    return (
      <WorkspaceScreen title="Move to a new wallet" eyebrow="MARTIAN REPUBLIC / WALLET">
        <WorkspaceNotice error>This wallet cannot be moved from here: it was not made from recovery words on this phone.</WorkspaceNotice>
      </WorkspaceScreen>
    );
  }
  if (pending?.toWalletID && !newWallet && step !== 'done') {
    return (
      <WorkspaceScreen title="Move to a new wallet" eyebrow="MARTIAN REPUBLIC / WALLET">
        <WorkspaceNotice error action="Start again" onPress={restart}>
          The new wallet for this move is no longer on this phone.
        </WorkspaceNotice>
      </WorkspaceScreen>
    );
  }

  return (
    <WorkspaceScreen title="Move to a new wallet" eyebrow="MARTIAN REPUBLIC / WALLET" back={!working}>
      {error ? <WorkspaceNotice error>{error}</WorkspaceNotice> : null}
      {working ? (
        <View style={local.working}>
          <ActivityIndicator color={civicColors.orange} />
          <Text style={styles.secondaryText}>{working}</Text>
        </View>
      ) : null}

      {step === 'intro' ? (
        <View style={styles.card} testID="MoveIntro">
          <Text style={styles.secondaryText}>
            Use this when someone else may know this wallet’s twelve words. It makes a new wallet with new words, moves every coin to it
            {isCivic ? ', and then moves your Republic identity to it once other citizens approve' : ''}.
          </Text>
          <Row label="Moving from" value={oldWallet.getLabel()} />
          {isOlderFundsWallet(oldWallet) ? (
            <Text style={styles.caption}>
              Coins on addresses that earlier versions of the Republic’s wallet used are not included. Run “Find older funds” on this wallet
              first if you used the website wallet.
            </Text>
          ) : null}
          <CivicButton title="Create the new wallet" icon="plus" disabled={!!working} onPress={createNewWallet} testID="MoveCreate" />
          {others.length > 0 && !choosing ? (
            <CivicButton title="Use a wallet already on this phone" secondary onPress={() => setChoosing(true)} testID="MoveChoose" />
          ) : null}
          {choosing
            ? others.map(item => (
                <TouchableOpacity
                  key={item.getID()}
                  accessibilityRole="button"
                  onPress={() => save({ toWalletID: item.getID(), stage: 'coins', existing: true })}
                  style={local.option}
                  testID={`MoveTo-${item.getID()}`}
                >
                  <Text style={local.wordText}>{item.getLabel()}</Text>
                  <Text style={styles.caption}>{civicAddressOf(item)}</Text>
                </TouchableOpacity>
              ))
            : null}
        </View>
      ) : null}

      {step === 'words' && newWallet ? <Words wallet={newWallet} onDone={() => save({ stage: 'check' })} /> : null}

      {step === 'check' && newWallet ? (
        <Check
          wallet={newWallet}
          onBack={() => save({ stage: 'words' })}
          onDone={async () => {
            newWallet.setUserHasSavedExport(true);
            await saveToDisk();
            await save({ stage: 'coins' });
          }}
        />
      ) : null}

      {step === 'coins' && newWallet ? (
        <>
          <SectionHeading title="Move the coins" />
          <View style={styles.card} testID="MoveCoins">
            {!plan ? (
              <>
                <Text style={styles.secondaryText}>
                  Every coin in the old wallet goes to your new wallet’s first address. Do this first: whoever knows the old words could
                  move them too.
                </Text>
                <Copyable label="New wallet address" value={civicAddressOf(newWallet)} />
                <CivicButton title="Count the coins" disabled={!!working} onPress={prepareCoins} testID="MovePrepare" />
              </>
            ) : plan.moves.length === 0 ? (
              <>
                <Text style={styles.secondaryText}>The old wallet holds no coins that can be moved.</Text>
                <CivicButton
                  title="Continue"
                  onPress={() => (isCivic ? save({ stage: 'identity' }) : finishPlainMove().then(() => setStep('done')))}
                  testID="MoveNoCoins"
                />
              </>
            ) : (
              <>
                <Row label="In the old wallet" value={formatMars(plan.total)} />
                <Row label="Network fee" value={feeAmountText(plan.moves.reduce((sum, m) => sum + m.fee, 0)) || '—'} />
                <Row label="Will arrive" value={formatMars(plan.moves.reduce((sum, m) => sum + m.amount, 0))} strong />
                {plan.moves.length > 1 ? <Text style={styles.caption}>This takes {plan.moves.length} transactions.</Text> : null}
                {plan.left > 0 ? (
                  <Text style={styles.caption}>
                    {plan.left} very small {plan.left === 1 ? 'coin stays' : 'coins stay'} behind ({formatMars(plan.leftValue)}): moving
                    them would cost more than they are worth.
                  </Text>
                ) : null}
                {sent.map(item => (
                  <Copyable key={item.txid} label="Sent: transaction ID" value={item.txid} />
                ))}
                <CivicButton
                  title={sent.length ? 'Send the rest' : `Move ${formatMars(plan.total)}`}
                  disabled={!!working}
                  onPress={moveCoins}
                  testID="MoveSend"
                />
              </>
            )}
          </View>
        </>
      ) : null}

      {step === 'identity' && newWallet ? (
        <>
          <SectionHeading title="Move your Republic identity" />
          <View style={styles.card} testID="MoveIdentity">
            <Text style={styles.secondaryText}>
              Your new wallet publishes a move request on the Marscoin chain, signed by both wallets. Citizens who know you approve it from
              their own wallets, and after a challenge window of about one sol the Republic follows the chain.
            </Text>
            <Copyable label="New civic address" value={civicAddressOf(newWallet)} />
            {feeReady === false ? (
              <Text style={styles.caption}>
                The new wallet needs a little Marscoin to pay for the request: send about 0.01 MARS to the address above, then check again.
              </Text>
            ) : null}
            {feeReady ? (
              <CivicButton title="Publish the move request" disabled={!!working} onPress={publishRequest} testID="MovePublish" />
            ) : (
              <CivicButton title="Check the new wallet" disabled={!!working} onPress={checkFee} testID="MoveCheckFee" />
            )}
          </View>
        </>
      ) : null}

      {step === 'approvals' && newWallet ? (
        <>
          <SectionHeading title="Waiting for citizens to approve" />
          <View style={styles.card} testID="MoveApprovals">
            {!request ? (
              <Text style={styles.secondaryText}>
                Your request is on its way into a block. It appears here once the Republic has seen it on the chain.
              </Text>
            ) : (
              <>
                <Row label="Approvals" value={`${request.approvals} of ${request.needed}`} strong />
                {request.objections > 0 ? <Row label="Objections" value={String(request.objections)} /> : null}
                {request.windowEndsAt ? <Row label="Window closes" value={new Date(request.windowEndsAt).toLocaleString()} /> : null}
                {request.status === 'contested' ? (
                  <Text style={styles.caption}>
                    Another move request names your identity. Citizens decide between them; contact the citizens who know you.
                  </Text>
                ) : null}
                {['rejected', 'expired'].includes(request.status) ? (
                  <Text style={styles.caption}>This request did not get enough approvals in time. You can publish a new one.</Text>
                ) : null}
              </>
            )}
            <Text style={styles.caption}>
              Ask citizens who know you, by phone or in person, to open Martian Republic and approve your move from their home screen.
            </Text>
            <Copyable label="Your request" value={pending?.requestTxid || ''} />
            {['rejected', 'expired'].includes(request?.status) ? (
              <CivicButton
                title="Publish a new request"
                disabled={!!working}
                onPress={() => save({ stage: 'identity' })}
                testID="MoveRetry"
              />
            ) : (
              <CivicButton title="Check now" secondary disabled={!!working} onPress={checkRequest} testID="MoveCheckRequest" />
            )}
          </View>
        </>
      ) : null}

      {step === 'done' ? (
        <View style={styles.card} testID="MoveDone">
          <Text style={styles.cardTitle}>Moved</Text>
          <Text style={styles.secondaryText}>
            Your coins are in the new wallet. The old wallet is marked “{MOVED_LABEL}”: do not receive coins on it again, and tell anyone
            who pays you, such as a mining pool, your new address.
          </Text>
          <CivicButton title="Done" onPress={() => navigation.goBack()} testID="MoveFinish" />
        </View>
      ) : null}
    </WorkspaceScreen>
  );
}

// The twelve words, kept out of screenshots and the app switcher.
function Words({ wallet, onDone }) {
  const { enableBlur, disableBlur } = usePrivacy();
  useEffect(() => {
    enableBlur();
    return () => disableBlur();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const words = wallet.getSecret().trim().split(/\s+/);
  return (
    <>
      <SectionHeading title="Write down the new words" />
      <View style={styles.card} testID="MoveWords">
        <Text style={styles.secondaryText}>
          These twelve words are the only way back into the new wallet. Write them on paper, in order. Never type them into a website.
        </Text>
        <View style={local.grid}>
          {words.map((word, index) => (
            <View key={index} style={local.word}>
              <Text style={local.wordNumber}>{index + 1}</Text>
              <Text style={local.wordText}>{word}</Text>
            </View>
          ))}
        </View>
        <CivicButton title="I wrote them down" onPress={onDone} testID="MoveWordsDone" />
      </View>
    </>
  );
}

// Three of the words, to be sure the paper copy exists and is right.
function Check({ wallet, onDone, onBack }) {
  const quiz = useMemo(() => backupQuiz(wallet.getSecret().trim().split(/\s+/), n => Math.floor(Math.random() * n)), [wallet]);
  const [round, setRound] = useState(0);
  const [wrong, setWrong] = useState([]);
  const current = quiz[round];
  const choose = option => {
    if (option !== current.answer) {
      setWrong(previous => [...previous, option]);
      return;
    }
    setWrong([]);
    if (round + 1 < quiz.length) setRound(round + 1);
    else onDone();
  };
  return (
    <>
      <SectionHeading title="Check the words" action="Show them again" onPress={onBack} />
      <View style={styles.card} testID="MoveCheck">
        <Text style={styles.secondaryText}>
          Which is the {ordinal(current.number)} word? ({round + 1} of {quiz.length})
        </Text>
        {current.options.map(option => (
          <TouchableOpacity
            key={option}
            accessibilityRole="button"
            disabled={wrong.includes(option)}
            onPress={() => choose(option)}
            style={[local.option, wrong.includes(option) && local.optionWrong]}
          >
            <Text style={[local.wordText, wrong.includes(option) && local.wordWrong]}>{option}</Text>
          </TouchableOpacity>
        ))}
      </View>
    </>
  );
}

const local = StyleSheet.create({
  working: { flexDirection: 'row', alignItems: 'center', gap: 10, marginVertical: 8 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  word: {
    width: '31%',
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 6,
    paddingVertical: 8,
    paddingHorizontal: 8,
    borderWidth: 1,
    borderColor: civicColors.border,
  },
  wordNumber: { color: civicColors.muted, fontFamily: 'ChakraPetch-Medium', fontSize: 12, minWidth: 16 },
  wordText: { color: civicColors.text, fontFamily: 'ChakraPetch-SemiBold', fontSize: 15 },
  wordWrong: { color: civicColors.muted, textDecorationLine: 'line-through' },
  option: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 12, borderWidth: 1, borderColor: civicColors.border },
  optionWrong: { opacity: 0.5 },
});
