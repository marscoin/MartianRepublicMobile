import React, { useCallback, useState } from 'react';
import { StyleSheet, Text } from 'react-native';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import axios from 'axios';
import { getCivicToken, useCivicSession } from '../../blue_modules/civic-api';
import { fetchCivicTodo } from '../../blue_modules/civic-move-records';
import MarsFrame from '../../components/MarsFrame';
import { SectionHeading, SmallAction, styles } from './WorkspaceUi';

const MAX_SHOWN = 5;

// Where each kind of task leads, what its button says, and what its time means.
const ACTIONS = {
  'approve-move': {
    label: 'Review',
    icon: 'shield',
    due: 'Approve by',
    open: (navigation, ref) => navigation.navigate('ApproveMove', { txid: ref }),
  },
  vote: {
    label: 'Vote',
    icon: 'check-square',
    due: 'Voting closes',
    open: (navigation, ref) => navigation.navigate('ProposalDetail', { proposalId: Number(ref) || ref }),
  },
  endorse: {
    label: 'Endorse',
    icon: 'user-check',
    // The item names the applicant's civic address: open their endorsement directly.
    open: async (navigation, ref, item) => navigation.navigate('EndorseConfirmationScreen', { person: await applicant(ref, item) }),
  },
};

const ADDRESS = /^M[1-9A-HJ-NP-Za-km-z]{25,34}$/;
const httpsLink = link => (typeof link === 'string' && link.startsWith('https://') ? link : undefined);

// The applicant to endorse: their civic address from the to-do item, with the
// name and photo the Republic shows publicly. Without an answer, the name in
// the item's title is used.
export async function applicant(address, item, get = axios.get) {
  let citizen = null;
  if (ADDRESS.test(address || '')) {
    try {
      const response = await get(`https://martianrepublic.org/api/citizen/${encodeURIComponent(address)}`, { timeout: 6000 });
      citizen = response?.data?.citizen || null;
    } catch (_) {
      // Shown without a photo.
    }
  }
  const fromTitle = typeof item?.title === 'string' ? item.title.replace(/^Endorse\s+/, '') : '';
  const fullname = [citizen?.firstname, citizen?.lastname].filter(x => typeof x === 'string' && x).join(' ') || fromTitle;
  return {
    address,
    user: {
      fullname,
      citizen: citizen
        ? { displayname: citizen.displayname, avatar_link: httpsLink(citizen.avatar_link), liveness_link: httpsLink(citizen.liveness_link) }
        : undefined,
    },
  };
}

const dueText = (dueAt, prefix = 'Until') => {
  if (!dueAt) return '';
  const date = new Date(dueAt);
  if (Number.isNaN(date.getTime())) return '';
  const day = date.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  const time = date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return `${prefix} ${day}, ${time}`;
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
          <MarsFrame key={`${item.kind}:${item.ref}`} tab style={todo.card} testID={`Todo-${item.kind}`}>
            <Text style={styles.cardTitle}>{item.title}</Text>
            {item.detail ? <Text style={styles.secondaryText}>{item.detail}</Text> : null}
            {item.dueAt ? <Text style={styles.caption}>{dueText(item.dueAt, action.due)}</Text> : null}
            <SmallAction title={action.label} icon={action.icon} onPress={() => action.open(navigation, item.ref, item)} />
          </MarsFrame>
        );
      })}
    </>
  );
}

// The same inner spacing as Home's other cards, clear of the orange tab.
const todo = StyleSheet.create({
  card: { padding: 20, gap: 12, marginBottom: 12 },
});
