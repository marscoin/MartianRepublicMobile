import React from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useNavigation, useRoute } from '@react-navigation/native';
import { CivicBrand, CivicButton, civicColors, civicStyles } from '../../components/CivicUi';

// "Done" returns to where the endorsement was opened, Home's to-do or the
// citizens list, and takes the confirmation and success screens away with it.
export function leaveEndorsement(navigation) {
  const state = navigation.getState?.();
  const routes = state?.routes || [];
  const index = typeof state?.index === 'number' ? state.index : routes.length - 1;
  if (routes[index - 1]?.name === 'EndorseConfirmationScreen' && index >= 2 && typeof navigation.pop === 'function') {
    navigation.pop(2);
  } else if (navigation.canGoBack?.()) {
    navigation.goBack();
  } else {
    navigation.navigate('CitizenScreen');
  }
}

export default function EndorseSuccessScreen() {
  const navigation = useNavigation();
  const { params } = useRoute();
  return (
    <SafeAreaView style={civicStyles.screen} edges={['top', 'left', 'right']}>
      <ScrollView contentContainerStyle={[civicStyles.content, styles.content]}>
        <CivicBrand subtitle="CITIZENSHIP / ENDORSEMENT" />
        <Text style={civicStyles.title}>Endorsement submitted.</Text>
        <Text style={civicStyles.body}>
          Thank you for helping build the Republic. Your endorsement is awaiting blockchain confirmation and will appear on the recipient’s
          profile after it is processed.
        </Text>
        {params?.txid && (
          <View style={styles.receipt}>
            <Text style={civicStyles.eyebrow}>TRANSACTION</Text>
            <Text selectable style={styles.txid}>
              {params.txid}
            </Text>
          </View>
        )}
        <CivicButton title="Done" onPress={() => leaveEndorsement(navigation)} testID="EndorseDone" />
      </ScrollView>
    </SafeAreaView>
  );
}
const styles = StyleSheet.create({
  content: { justifyContent: 'center', gap: 28, paddingBottom: 40 },
  receipt: {
    backgroundColor: civicColors.panel,
    padding: 20,
    borderRadius: 16,
    gap: 12,
  },
  txid: { color: civicColors.text, fontSize: 14, lineHeight: 22 },
});
