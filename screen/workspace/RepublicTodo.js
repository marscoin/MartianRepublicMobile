import React, { useCallback, useState } from 'react';
import { Text } from 'react-native';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import axios from 'axios';
import { getCivicToken, useCivicSession } from '../../blue_modules/civic-api';
import { fetchCivicTodo } from '../../blue_modules/civic-move-records';
import MarsFrame from '../../components/MarsFrame';
import { SectionHeading, SmallAction, styles } from './WorkspaceUi';

const MAX_SHOWN = 5;

// Where each kind of task leads, and what its button says.
const ACTIONS = {
  'approve-move': { label: 'Review', icon: 'shield', open: (navigation, ref) => navigation.navigate('ApproveMove', { txid: ref }) },
  vote: {
    label: 'Vote',
    icon: 'check-square',
    open: (navigation, ref) => navigation.navigate('ProposalDetail', { proposalId: Number(ref) || ref }),
  },
  endorse: { label: 'Endorse', icon: 'user-check', open: navigation => navigation.navigate('CitizenScreen') },
};

const dueText = dueAt => {
  if (!dueAt) return '';
  const date = new Date(dueAt);
  return Number.isNaN(date.getTime()) ? '' : `Until ${date.toLocaleString()}`;
};

// "Your Republic to-do": what this citizen can act on now, most urgent first.
// Shown only when there is something to do.
export default function RepublicTodo() {
  const navigation = useNavigation();
  const session = useCivicSession();
  const [items, setItems] = useState([]);

  const load = useCallback(async () => {
    if (session.status !== 'active') {
      setItems([]);
      return;
    }
    try {
      const token = await getCivicToken();
      setItems(await fetchCivicTodo({ token, get: axios.get }));
    } catch (_) {
      // Keep what was shown; the next visit tries again.
    }
  }, [session.status]);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  if (!items.length) return null;
  return (
    <>
      <SectionHeading title="Your Republic to-do" />
      {items.slice(0, MAX_SHOWN).map(item => {
        const action = ACTIONS[item.kind];
        return (
          <MarsFrame key={`${item.kind}:${item.ref}`} tab testID={`Todo-${item.kind}`}>
            <Text style={styles.cardTitle}>{item.title}</Text>
            {item.detail ? <Text style={styles.secondaryText}>{item.detail}</Text> : null}
            {item.dueAt ? <Text style={styles.caption}>{dueText(item.dueAt)}</Text> : null}
            <SmallAction title={action.label} icon={action.icon} onPress={() => action.open(navigation, item.ref)} />
          </MarsFrame>
        );
      })}
    </>
  );
}
