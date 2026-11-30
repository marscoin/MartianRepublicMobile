import React, { useCallback, useState } from 'react';
import { StyleSheet, Text } from 'react-native';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import axios from 'axios';
import { getCivicToken, useCivicSession } from '../../blue_modules/civic-api';
import { UPDATE_ACTIONS, fetchApplicationStatus, sentBackMessage } from '../../blue_modules/application-status';
import { CivicButton } from '../../components/CivicUi';
import MarsFrame from '../../components/MarsFrame';
import { styles } from './WorkspaceUi';

// Asks the Republic whether the signed-in applicant's application was sent
// back, each time the screen comes into view. { part, reason, at } or null.
export function useApplicationSentBack({ skip = false } = {}) {
  const session = useCivicSession();
  const [answer, setAnswer] = useState({});
  const load = useCallback(async () => {
    if (skip || session.status !== 'active' || !session.address) {
      setAnswer({});
      return;
    }
    try {
      const token = await getCivicToken();
      setAnswer({ address: session.address, sentBack: await fetchApplicationStatus({ token, get: axios.get }) });
    } catch (_) {
      // Keep what was shown; the next visit asks again.
    }
  }, [skip, session.status, session.address]);
  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );
  return answer.address === session.address ? answer.sentBack || null : null;
}

// The applicant's own card: why their application was sent back, and a
// button to the application screen where they change that part.
export function SentBackCard({ sentBack, onUpdate }) {
  if (!sentBack) return null;
  return (
    <MarsFrame tab style={card.card} testID="ApplicationSentBack">
      <Text style={styles.caption}>YOUR APPLICATION</Text>
      <Text style={styles.body}>{sentBackMessage(sentBack)}</Text>
      {onUpdate ? (
        <CivicButton
          title={UPDATE_ACTIONS[sentBack.part]}
          icon={sentBack.part === 'video' ? 'video' : 'camera'}
          onPress={() => onUpdate(sentBack)}
          testID="UpdateSentBackApplication"
        />
      ) : null}
    </MarsFrame>
  );
}

// Home and the citizens list: the card, when there is something to fix.
export default function ApplicationSentBack({ skip = false }) {
  const navigation = useNavigation();
  const sentBack = useApplicationSentBack({ skip });
  return (
    <SentBackCard
      sentBack={sentBack}
      onUpdate={({ part, reason }) => navigation.navigate('JoinGeneralPublicApplicationScreen', { sentBack: { part, reason } })}
    />
  );
}

const card = StyleSheet.create({
  card: { padding: 20, gap: 14, marginBottom: 12 },
});
