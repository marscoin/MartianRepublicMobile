import { marsAlert } from '../../components/MarsDialog';
import React, { useContext, useEffect, useRef, useState } from 'react';
import { Image, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Icon } from 'react-native-elements';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useNavigation, useRoute } from '@react-navigation/native';
import axios from 'axios';
import BigNumber from 'bignumber.js';
import { BlueStorageContext } from '../../blue_modules/storage-context';
import { getCivicToken } from '../../blue_modules/civic-api';
import { readCitizenshipDraft, saveCitizenshipDraft } from '../../blue_modules/citizenship-draft';
import { endorsementRecipient, prepareEndorsement } from '../../blue_modules/civic-endorsement';
import { publishCitizenshipTransaction } from '../../blue_modules/citizenship-publication';
import { rememberEndorsement } from '../../blue_modules/recent-endorsements';
import { SEND_BACK_REASONS, sendBackApplication } from '../../blue_modules/application-status';
import NetworkTransactionFees from '../../models/networkTransactionFees';
import { CivicBack, CivicBrand, CivicButton, civicColors, civicStyles } from '../../components/CivicUi';

const MARSConnection = require('../../blue_modules/MARSConnection');

const ADDRESS = /^M[1-9A-HJ-NP-Za-km-z]{25,34}$/;
const photoLink = link => (typeof link === 'string' && link.trim() ? link.trim() : null);
export const NO_PHOTO = 'This applicant has no photo yet. Citizens can only endorse someone whose photo they have checked.';
export const PHOTO_NOT_LOADED = "This applicant's photo did not load, so it cannot be checked. Try again later.";

// The applicant's photo: the one that came with them, or else the one the
// Republic has on record now. Null when there is none, or it cannot be checked.
export async function applicantPhoto(person, recipient, get = axios.get) {
  const known = photoLink((person?.user?.citizen || person?.citizen)?.avatar_link);
  if (known) return known;
  if (!ADDRESS.test(recipient || '')) return null;
  try {
    const response = await get(`https://martianrepublic.org/api/citizen/${encodeURIComponent(recipient)}`, { timeout: 8000 });
    return photoLink(response?.data?.citizen?.avatar_link);
  } catch (_) {
    return null;
  }
}

export default function EndorseConfirmationScreen() {
  const navigation = useNavigation();
  const { params } = useRoute();
  const person = params?.person;
  const recipient = endorsementRecipient(person);
  const { wallets } = useContext(BlueStorageContext);
  const wallet = wallets.find(item => item.civic);
  const address = wallet?._getExternalAddressByIndex(0);
  const identity = useRef(address);
  identity.current = address;
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [publication, setPublication] = useState(null);
  const [imageFailed, setImageFailed] = useState(false);
  // No photo, no endorsement: { recipient, link } once checked, link null without a photo.
  const [photo, setPhoto] = useState({});
  // The part this citizen sent back from here, if any: { recipient, part }.
  const [sentBack, setSentBack] = useState({});
  const [sendingBack, setSendingBack] = useState(false);
  const profile = person?.user?.citizen || person?.citizen;
  const name = person?.user?.fullname || profile?.displayname || 'Fellow Martian';
  // A recipient-specific encrypted draft keeps independent endorsements apart.
  const draftKey = civicAddress => `${civicAddress}.endorsement.${recipient}`;
  const readDraft = civicAddress => readCitizenshipDraft(draftKey(civicAddress));
  const saveDraft = (civicAddress, changes) => saveCitizenshipDraft(draftKey(civicAddress), changes);

  useEffect(() => {
    let active = true;
    applicantPhoto(person, recipient).then(link => {
      if (active) setPhoto({ recipient, link });
    });
    return () => {
      active = false;
    };
  }, [person, recipient]);
  useEffect(() => setImageFailed(false), [photo.link]);
  const photoChecked = photo.recipient === recipient;
  const sentBackPart = sentBack.recipient === recipient ? sentBack.part : null;
  // A photo just sent back is no longer there to check.
  const hasPhoto = photoChecked && !!photo.link && sentBackPart !== 'photo';
  // Nor is one that does not load.
  const photoSeen = hasPhoto && !imageFailed;
  // The applicant's full profile: bio, the large photo and the liveness video.
  const canOpenProfile = ADDRESS.test(recipient || '');
  const openProfile = () => navigation.navigate('IndividualCitizenScreen', { person: { ...person, address: recipient } });

  // "Send back application": which part is wrong, a short confirmation, then the Republic.
  const sendBack = async part => {
    if (lock.current) return;
    lock.current = true;
    setSendingBack(true);
    try {
      const token = await getCivicToken();
      const status = await sendBackApplication({ token, post: axios.post, applicant: recipient, part });
      setSentBack({ recipient, part });
      marsAlert(
        'Application sent back',
        status === 'already_sent_back'
          ? `${name}'s ${part} was already sent back. They have been asked to update it.`
          : `${name} will be asked to update their ${part} and publish the application again. Thank you for checking.`,
        [{ text: 'Done', onPress: () => navigation.goBack() }],
      );
    } catch (error) {
      marsAlert('Application not sent back', error.message || 'Check your connection and try again.');
    } finally {
      lock.current = false;
      setSendingBack(false);
    }
  };
  const confirmSendBack = ({ part, reason }) =>
    marsAlert(
      `Send back ${name}'s application?`,
      `${reason}.\n\nTheir ${part} is cleared so they can add a new one, and a public note is posted in the forum.`,
      [
        { text: 'Send back', style: 'destructive', onPress: () => sendBack(part) },
        { text: 'Cancel', style: 'cancel' },
      ],
    );
  const askSendBack = () =>
    marsAlert('What needs to be redone?', `${name} will be told why and asked to fix it.`, [
      ...SEND_BACK_REASONS.map(choice => ({ text: choice.reason, onPress: () => confirmSendBack(choice) })),
      { text: 'Cancel', style: 'cancel' },
    ]);

  useEffect(() => {
    let active = true;
    setPublication(null);
    if (address && recipient) {
      readCitizenshipDraft(`${address}.endorsement.${recipient}`)
        .then(draft => {
          if (active) setPublication(draft.publication || null);
        })
        .catch(() => {
          if (active) marsAlert('Draft unavailable', 'Your saved endorsement could not be read. Try again before publishing.');
        });
    }
    return () => {
      active = false;
    };
  }, [address, recipient]);

  const run = async submit => {
    if (lock.current || !wallet || !photoSeen || sentBackPart) return;
    lock.current = true;
    setBusy(true);
    try {
      await MARSConnection.waitTillConnected();
      if (identity.current !== address) throw new Error('Your civic identity changed. Open this endorsement again.');
      if (submit) {
        const submitted = await publishCitizenshipTransaction({
          wallet,
          publication,
          saveDraft,
          findTransaction: MARSConnection.getTxHex,
        });
        // Home's to-do lists this applicant until the chain confirms it: show it as done meanwhile.
        await rememberEndorsement(address, { recipient, txid: submitted.txid });
        if (identity.current === address) {
          setPublication(submitted);
          navigation.navigate('EndorseSuccessScreen', {
            person,
            txid: submitted.txid,
          });
        }
      } else {
        const fees = await NetworkTransactionFees.recommendedFees();
        const prepared = await prepareEndorsement({
          wallet,
          recipient,
          feeRate: Number(fees.mediumFee),
          readDraft,
          saveDraft,
          pin: async (payload, civicAddress) => {
            const token = await getCivicToken();
            if (identity.current !== address) throw new Error('Your civic identity changed. Open this endorsement again.');
            const response = await axios.post(
              'https://martianrepublic.org/api/pinjson',
              {
                type: 'endorsement',
                payload: JSON.stringify(payload),
                address: civicAddress,
              },
              { headers: { Authorization: `Bearer ${token}` }, timeout: 90000 },
            );
            return response.data.Hash;
          },
        });
        if (identity.current === address) setPublication(prepared);
      }
    } catch (error) {
      marsAlert(submit ? 'Submission pending' : 'Endorsement not prepared', error.message || 'Check your connection and try again.');
      if (submit) {
        const draft = await readDraft(address).catch(() => ({}));
        if (identity.current === address && draft.publication) setPublication(draft.publication);
      }
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };

  return (
    <SafeAreaView style={civicStyles.screen} edges={['top', 'left', 'right']}>
      <ScrollView contentContainerStyle={[civicStyles.content, styles.content]}>
        <CivicBack onPress={() => navigation.goBack()} />
        <CivicBrand subtitle="CITIZENSHIP / ENDORSEMENT" />
        <Text style={civicStyles.title}>Stand behind a fellow Martian.</Text>
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel={`View ${name}'s full profile`}
          disabled={!canOpenProfile}
          onPress={openProfile}
          style={styles.person}
          testID="EndorseApplicantCard"
        >
          {photoSeen ? (
            <Image source={{ uri: photo.link }} onError={() => setImageFailed(true)} style={styles.avatar} />
          ) : (
            // No stand-in picture: it could be taken for the applicant's own photo.
            <View style={[styles.avatar, styles.noPhoto]} testID="EndorseNoPhotoPlaceholder">
              <Icon name="camera-off" type="feather" size={24} color={civicColors.muted} />
            </View>
          )}
          <View style={styles.personText}>
            <Text style={styles.name}>{name}</Text>
            <Text style={styles.address}>{recipient || 'Civic address unavailable'}</Text>
          </View>
          {canOpenProfile && <Icon name="chevron-right" type="feather" size={20} color={civicColors.muted} />}
        </TouchableOpacity>
        {canOpenProfile && (
          <TouchableOpacity accessibilityRole="button" onPress={openProfile} style={styles.profileLink} testID="EndorseViewProfile">
            <Icon name="user" type="feather" size={16} color={civicColors.orange} />
            <Text style={styles.profileLinkText}>View full profile</Text>
          </TouchableOpacity>
        )}
        {sentBackPart ? (
          <Text style={styles.sentBack} testID="EndorseSentBack">
            You sent back this application. {name} will be asked to update their {sentBackPart}.
          </Text>
        ) : wallet && recipient && recipient !== address ? (
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityState={{ disabled: sendingBack || busy }}
            disabled={sendingBack || busy}
            onPress={askSendBack}
            style={styles.sendBack}
            testID="SendBackApplication"
          >
            <Icon name="corner-up-left" type="feather" size={16} color={civicColors.muted} />
            <Text style={styles.sendBackText}>{sendingBack ? 'Sending back…' : 'Send back application'}</Text>
          </TouchableOpacity>
        ) : null}
        <Text style={civicStyles.body}>
          Endorse someone whose identity you have reviewed. Your civic address and this endorsement will be public.
        </Text>
        {publication && (
          <View style={styles.receipt}>
            <Text style={civicStyles.eyebrow}>NETWORK FEE</Text>
            <Text style={styles.fee}>{new BigNumber(publication.fee).dividedBy(100000000).toFixed(8)} MARS</Text>
            <Text style={civicStyles.body}>
              {publication.status === 'submitted'
                ? 'Submitted. Awaiting blockchain confirmation.'
                : publication.status === 'pending'
                  ? 'The network has not confirmed receipt. Your signed transaction is saved; retry submits the same endorsement.'
                  : 'Saved for review. Confirm below to submit your endorsement.'}
            </Text>
          </View>
        )}
        {photoChecked && !photoSeen && !sentBackPart && publication?.status !== 'submitted' && (
          <Text style={styles.warning} testID="EndorseNoPhoto">
            {hasPhoto ? PHOTO_NOT_LOADED : NO_PHOTO}
          </Text>
        )}
        {publication?.status === 'submitted' ? (
          <CivicButton
            title="View submission"
            onPress={() =>
              navigation.navigate('EndorseSuccessScreen', {
                person,
                txid: publication.txid,
              })
            }
          />
        ) : (
          <CivicButton
            disabled={busy || sendingBack || !wallet || !recipient || !photoSeen || !!sentBackPart}
            title={
              busy
                ? 'Please wait…'
                : !publication
                  ? 'Review endorsement fee'
                  : publication.status === 'pending'
                    ? 'Retry submission'
                    : 'Confirm endorsement'
            }
            onPress={() => run(!!publication)}
            icon="check"
          />
        )}
        {!wallet && <Text style={civicStyles.body}>Restore your civic wallet to endorse someone.</Text>}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  content: { gap: 24, paddingBottom: 40 },
  person: {
    flexDirection: 'row',
    gap: 16,
    alignItems: 'center',
    backgroundColor: civicColors.panel,
    padding: 16,
    borderRadius: 16,
  },
  personText: { flex: 1, gap: 8 },
  avatar: { width: 64, height: 64, borderRadius: 12 },
  noPhoto: { backgroundColor: civicColors.border, alignItems: 'center', justifyContent: 'center' },
  profileLink: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 8, paddingVertical: 6, marginTop: -8 },
  profileLinkText: { color: civicColors.orange, fontSize: 15 },
  name: {
    color: civicColors.text,
    fontFamily: 'ChakraPetch-Bold',
    fontSize: 21,
  },
  address: { color: civicColors.muted, fontSize: 12, lineHeight: 18 },
  warning: { color: civicColors.warn, fontSize: 16, lineHeight: 24 },
  sendBack: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 8, paddingVertical: 6, marginTop: -8 },
  sendBackText: { color: civicColors.muted, fontSize: 15 },
  sentBack: { color: civicColors.muted, fontSize: 15, lineHeight: 22, marginTop: -8 },
  receipt: {
    backgroundColor: civicColors.panel,
    padding: 20,
    borderRadius: 16,
    gap: 12,
  },
  fee: {
    color: civicColors.orange,
    fontFamily: 'ChakraPetch-Bold',
    fontSize: 24,
  },
});
