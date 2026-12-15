// Test payment screen, used while payments are simulated (server PAYMENT_MODE=mock).
// Stands in for UPI checkout: the customer picks a UPI app, which opens a simulated UPI app screen
// (app/upi/[id].tsx: confirm, test PIN, success). "Simulate failed payment" and Cancel take nothing.
import { Ionicons } from '@expo/vector-icons';
import { router, useLocalSearchParams } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { api, errorText, type Order } from '../../src/api';
import { Button, Card, Header, Notice, Screen } from '../../src/components/ui';
import { rupees } from '../../src/orderText';
import { useTheme } from '../../src/theme';

const UPI_APPS: { name: string; icon: keyof typeof Ionicons.glyphMap }[] = [
  { name: 'Google Pay', icon: 'card-outline' },
  { name: 'PhonePe', icon: 'phone-portrait-outline' },
  { name: 'Paytm', icon: 'wallet-outline' },
  { name: 'Other UPI app', icon: 'apps-outline' },
];

export default function TestPayment() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { colors } = useTheme();
  const [order, setOrder] = useState<Order>();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.order(id).then(setOrder, (e) => setError(errorText(e)));
  }, [id]);

  function pay(app: string) {
    router.push({ pathname: '/upi/[id]', params: { id, app } });
  }

  function fail() {
    Alert.alert('Payment failed', 'The bank declined the payment (simulated). No money was taken. You can try again.');
  }

  function cancel() {
    router.back();
    Alert.alert('Payment cancelled', 'No money was taken. The order will expire on its own.');
  }

  return (
    <Screen>
      <Header title="Payment" onBack={cancel} />
      <View style={[styles.banner, { backgroundColor: colors.warningSoft }]}>
        <Ionicons name="flask" size={20} color={colors.warning} />
        <Text style={{ color: colors.warning, flex: 1 }}>Test mode: payments are simulated. No money is taken.</Text>
      </View>

      {error ? <Notice text={error} tone="bad" /> : null}

      <Card style={{ alignItems: 'center', gap: 8 }}>
        <Text style={{ color: colors.subtle, fontSize: 16 }}>Pay to Water Dispenser</Text>
        <Text style={[styles.amount, { color: colors.text }]}>{order ? rupees(order.amountPaise) : '…'}</Text>
        <Text style={{ color: colors.textMuted, fontSize: 16 }}>{order ? `${order.ml} ml drinking water` : ''}</Text>
      </Card>

      <Text style={{ color: colors.textMuted, fontSize: 16 }}>Choose a UPI app</Text>
      <Card style={{ paddingVertical: 4, paddingHorizontal: 0 }}>
        {UPI_APPS.map((app, i) => (
          <Pressable
            key={app.name}
            onPress={() => pay(app.name)}
            disabled={!order}
            accessibilityRole="button"
            style={({ pressed }) => [
              styles.app,
              i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.divider },
              { opacity: !order ? 0.5 : pressed ? 0.6 : 1 },
            ]}
          >
            <View style={[styles.appIcon, { backgroundColor: colors.primarySoft }]}>
              <Ionicons name={app.icon} size={20} color={colors.primary} />
            </View>
            <Text style={{ color: colors.text, fontSize: 17, flex: 1 }}>{app.name}</Text>
            <Ionicons name="chevron-forward" size={20} color={colors.subtle} />
          </Pressable>
        ))}
      </Card>
      <Pressable onPress={fail} disabled={!order} accessibilityRole="button" style={styles.failLink}>
        <Text style={{ color: colors.bad, fontSize: 16, fontWeight: '600' }}>Simulate failed payment</Text>
      </Pressable>
      <Button label="Cancel" kind="secondary" onPress={cancel} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  banner: { flexDirection: 'row', alignItems: 'center', gap: 10, borderRadius: 12, padding: 12 },
  amount: { fontSize: 44, fontWeight: '700' },
  app: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 16, paddingVertical: 14, minHeight: 56 },
  appIcon: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  failLink: { alignItems: 'center', paddingVertical: 12 },
});
