import React, { useCallback, useContext, useRef, useState } from 'react';
import { ActivityIndicator, Image, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect, useNavigation, useRoute } from '@react-navigation/native';
import axios from 'axios';
import { BlueStorageContext } from '../../blue_modules/storage-context';
import { getCivicToken } from '../../blue_modules/civic-api';
import { readCitizenshipDraft, saveCitizenshipDraft } from '../../blue_modules/citizenship-draft';
import { publishCitizenshipTransaction } from '../../blue_modules/citizenship-publication';
import { fetchMoveRequest, fetchMoveRequests, prepareMoveVote } from '../../blue_modules/civic-move-records';
import { civicAddressOf } from '../../blue_modules/wallet-move';
import NetworkTransactionFees from '../../models/networkTransactionFees';
import { CivicButton, civicColors } from '../../components/CivicUi';
import { Copyable, Row } from '../swap/SwapUi';
import { WorkspaceNotice, WorkspaceScreen, styles } from '../workspace/WorkspaceUi';

const MARSConnection = require('../../blue_modules/MARSConnection');

const short = address => (address ? `${address.slice(0, 6)}…${address.slice(-4)}` : '');
const when = value => {
  const date = value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? date.toLocaleString() : '—';
};

// A citizen reviews someone's identity move and approves or objects to it
// with a chain record from their own civic wallet (docs/CIVIC_MOVE_SPEC.md).
export default function ApproveMove() {
  const navigation = useNavigation();
  const { txid } = useRoute().params || {};
  const { wallets } = useContext(BlueStorageContext);
  const civic = (wallets || []).find(wallet => wallet.civic) || null;
  const address = civic ? civicAddressOf(civic) : null;
  const [request, setRequest] = useState(undefined);
  const [myVote, setMyVote] = useState(null);
  const [error, setError] = useState('');
  const [working, setWorking] = useState('');
  const [sent, setSent] = useState(null);
  const busy = useRef(false);

  const load = useCallback(async () => {
    try {
      setRequest(await fetchMoveRequest({ txid, get: axios.get }));
    } catch (_) {
      setRequest(null);
    }
    try {
      const token = await getCivicToken();
      const mine = (await fetchMoveRequests({ token, get: axios.get })).find(item => item.txid === txid);
      if (mine) setMyVote(mine.myVote);
    } catch (_) {
      // Signed out or offline: the page still shows the request.
    }
  }, [txid]);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  const draftKey = civicAddress => `${civicAddress}.move-vote.${txid}`;
  const vote = approve => async () => {
    if (busy.current) return;
    busy.current = true;
    setWorking(approve ? 'Sending your approval…' : 'Sending your objection…');
    setError('');
    try {
      const fees = await NetworkTransactionFees.recommendedFees();
      const readDraft = civicAddress => readCitizenshipDraft(draftKey(civicAddress));
      const saveDraft = (civicAddress, changes) => saveCitizenshipDraft(draftKey(civicAddress), changes);
      const publication = await prepareMoveVote({
        wallet: civic,
        txid,
        approve,
        subject: request,
        feeRate: Number(fees.mediumFee),
        readDraft,
        saveDraft,
      });
      const submitted = await publishCitizenshipTransaction({
        wallet: civic,
        publication,
        saveDraft,
        findTransaction: MARSConnection.getTxHex,
      });
      setSent({ approve, txid: submitted.txid });
      setMyVote(approve ? 'approve' : 'object');
    } catch (e) {
      setError(e?.message || 'It could not be sent. Check your connection and try again.');
    } finally {
      busy.current = false;
      setWorking('');
    }
  };

  const title = 'Approve a move';
  const eyebrow = 'MARTIAN REPUBLIC / CITIZENS';
  if (request === undefined) {
    return (
      <WorkspaceScreen title={title} eyebrow={eyebrow}>
        <ActivityIndicator color={civicColors.orange} />
      </WorkspaceScreen>
    );
  }
  if (!request) {
    return (
      <WorkspaceScreen title={title} eyebrow={eyebrow}>
        <WorkspaceNotice error>
          This move request could not be found. It may not be in a block yet; try again in a few minutes.
        </WorkspaceNotice>
      </WorkspaceScreen>
    );
  }

  const own = address && (request.old === address || request.new === address);
  const open = ['pending', 'contested'].includes(request.status);
  const name = request.user.name;
  return (
    <WorkspaceScreen title={title} eyebrow={eyebrow} back={!working}>
      {error ? <WorkspaceNotice error>{error}</WorkspaceNotice> : null}
      <View style={styles.card} testID="ApproveMoveRequest">
        <View style={local.who}>
          {request.user.avatar ? <Image source={{ uri: request.user.avatar }} style={local.avatar} /> : null}
          <View style={styles.flex}>
            <Text style={styles.cardTitle}>{name}</Text>
            <Text style={styles.secondaryText}>is moving their civic identity</Text>
          </View>
        </View>
        <Row label="From" value={short(request.old)} />
        <Copyable label="To the new address" value={request.new} />
        {request.note ? <Text style={styles.secondaryText}>“{request.note}”</Text> : null}
        <Row label="Requested" value={when(request.requestedAt)} />
        <Row label="Approvals" value={`${request.approvals} of ${request.needed}`} strong />
        {request.objections > 0 ? <Row label="Objections" value={String(request.objections)} /> : null}
        <Row label="Window closes" value={when(request.windowEndsAt)} />
      </View>

      {request.status === 'contested' ? (
        <WorkspaceNotice>Another request names the same identity. Approve only the one the person confirms is theirs.</WorkspaceNotice>
      ) : null}
      {!open ? <WorkspaceNotice>This request is {request.status}.</WorkspaceNotice> : null}
      {own ? <WorkspaceNotice>This is a move of your own identity. Other citizens approve it.</WorkspaceNotice> : null}
      {!civic ? <WorkspaceNotice error>Restore your civic wallet to approve moves.</WorkspaceNotice> : null}

      {sent ? (
        <View style={styles.card} testID="ApproveMoveSent">
          <Text style={styles.cardTitle}>{sent.approve ? 'Approval sent' : 'Objection sent'}</Text>
          <Text style={styles.secondaryText}>
            It counts once the transaction is in a block. It appears in your wallet as a Republic record.
          </Text>
          <Copyable label="Transaction ID" value={sent.txid} />
          <CivicButton title="Done" onPress={() => navigation.goBack()} testID="ApproveMoveDone" />
        </View>
      ) : open && civic && !own ? (
        <View style={styles.card} testID="ApproveMoveActions">
          <Text style={styles.secondaryText}>
            Approve only if you have confirmed with {name} directly, by call or in person, that this move is theirs and the new address is
            theirs.
          </Text>
          {myVote ? (
            <Text style={styles.caption}>You have already {myVote === 'approve' ? 'approved' : 'objected to'} this move.</Text>
          ) : null}
          {working ? <ActivityIndicator color={civicColors.orange} /> : null}
          <CivicButton title="Approve" icon="check" disabled={!!working} onPress={vote(true)} testID="ApproveMoveYes" />
          <CivicButton title="Object" secondary disabled={!!working} onPress={vote(false)} testID="ApproveMoveNo" />
        </View>
      ) : null}
    </WorkspaceScreen>
  );
}

const local = StyleSheet.create({
  who: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  avatar: { width: 48, height: 48, borderRadius: 24, backgroundColor: civicColors.border },
});
