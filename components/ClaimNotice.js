import React, { useEffect, useState } from 'react';
import { Linking, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import axios from 'axios';
import { loadClaimsNotice, walletIsAffected } from '../blue_modules/claims-notice';
import { civicColors } from './CivicUi';

// Shown on a wallet only when the Republic has opened claims for a theft and
// one of this wallet's own addresses is on its list. See claims-notice.js.
export default function ClaimNotice({ wallet }) {
  const [notice, setNotice] = useState(null);
  const walletID = wallet?.getID?.();

  useEffect(() => {
    let live = true;
    loadClaimsNotice({ get: axios.get }).then(current => {
      if (live) setNotice(current && walletIsAffected(wallet, current) ? current : null);
    });
    return () => {
      live = false;
    };
    // The wallet object changes on every balance refresh; its ID does not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [walletID]);

  if (!notice) return null;
  return (
    <View style={styles.card} testID="ClaimNotice">
      <Text style={styles.title}>{notice.title}</Text>
      <Text style={styles.message}>{notice.message}</Text>
      <TouchableOpacity accessibilityRole="link" onPress={() => Linking.openURL(notice.url)} style={styles.button} testID="ClaimNoticeOpen">
        <Text style={styles.buttonText}>File a claim</Text>
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    marginHorizontal: 18,
    marginBottom: 18,
    padding: 16,
    borderWidth: 1,
    borderColor: civicColors.orange,
    borderRadius: 12,
    backgroundColor: civicColors.panel,
    gap: 8,
  },
  title: { color: civicColors.text, fontFamily: 'ChakraPetch-SemiBold', fontSize: 16, lineHeight: 21 },
  message: { color: civicColors.muted, fontSize: 14, lineHeight: 20 },
  button: {
    alignSelf: 'flex-start',
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: 16,
    borderRadius: 10,
    backgroundColor: civicColors.orange,
  },
  buttonText: { color: civicColors.background, fontFamily: 'ChakraPetch-SemiBold', fontSize: 15 },
});
