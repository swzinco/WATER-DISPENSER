// Simulated UPI app (test mode only). Stands in for the GPay / PhonePe / Paytm screen the customer
// sees after choosing an app: confirm the amount, enter the UPI PIN, then "Payment successful".
//
// The PIN is a test PIN: any 4 or 6 digits. It never leaves this screen (not sent, not stored).
// PIN 0000 simulates a wrong PIN. Deliberately plain: no real app's logo or colours.
import { Ionicons } from '@expo/vector-icons';
import { router, useLocalSearchParams } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Alert, BackHandler, Pressable, StyleSheet, Text, View } from 'react-native';
import { api, errorText, type Order } from '../../src/api';
import { Button, Card, Header, Screen } from '../../src/components/ui';
import { rupees } from '../../src/orderText';
import { useTheme } from '../../src/theme';

type Step = 'confirm' | 'pin' | 'processing' | 'success';
const WRONG_PIN = '0000';
const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'back', '0', 'ok'] as const;

export default function SimulatedUpiApp() {
  const { id, app } = useLocalSearchParams<{ id: string; app: string }>();
  const { colors } = useTheme();
  const [order, setOrder] = useState<Order>();
  const [step, setStep] = useState<Step>('confirm');
  const [pin, setPin] = useState('');
  const [pinError, setPinError] = useState<string | null>(null);
  const [txnId] = useState(() => `TEST${Date.now().toString().slice(-10)}`);

  useEffect(() => {
    api.order(id).then(setOrder, (e) => Alert.alert('Could not load the order', errorText(e)));
  }, [id]);

  // While paying, the hardware back button does nothing (like a real UPI app).
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => step === 'processing' || step === 'success');
    return () => sub.remove();
  }, [step]);

  function cancel() {
    router.back();
    Alert.alert('Payment cancelled', `You closed ${app}. No money was taken.`);
  }

  function press(key: (typeof KEYS)[number]) {
    // The error stays until the next confirm, so the keypad does not jump while typing.
    if (key === 'back') setPin((p) => p.slice(0, -1));
    else if (key === 'ok') submit();
    else setPin((p) => (p.length < 6 ? p + key : p));
  }

  async function submit() {
    setPinError(null);
    if (pin.length !== 4 && pin.length !== 6) {
      setPinError('Enter a 4 or 6 digit UPI PIN');
      return;
    }
    if (pin === WRONG_PIN) {
      setPin('');
      setPinError('Incorrect UPI PIN (simulated). No money was taken. Try again.');
      return;
    }
    setPin('');
    setStep('processing');
    await new Promise((r) => setTimeout(r, 1500)); // the bank "processing" the payment
    try {
      await api.mockPay(id);
      setStep('success');
      setTimeout(() => {
        // Back to Home, then the order screen: Back from the order then goes Home, not to payment.
        router.dismissAll();
        router.push({ pathname: '/order/[id]', params: { id } });
      }, 2000);
    } catch (e) {
      setStep('confirm');
      Alert.alert('Payment failed', errorText(e));
    }
  }

  const amount = order ? rupees(order.amountPaise) : '…';

  return (
    <Screen>
      <Header title={`${app} (simulated)`} onBack={step === 'confirm' || step === 'pin' ? cancel : undefined} />
      <View style={[styles.banner, { backgroundColor: colors.warningSoft }]}>
        <Ionicons name="flask" size={18} color={colors.warning} />
        <Text style={{ color: colors.warning, flex: 1 }}>Test UPI app. No money is taken.</Text>
      </View>

      {step === 'confirm' && (
        <>
          <Card style={{ alignItems: 'center', gap: 6 }}>
            <View style={[styles.avatar, { backgroundColor: colors.primarySoft }]}>
              <Ionicons name="water" size={28} color={colors.primary} />
            </View>
            <Text style={{ color: colors.subtle, fontSize: 15 }}>Paying</Text>
            <Text style={{ color: colors.text, fontSize: 19, fontWeight: '600' }}>Water Dispenser</Text>
            <Text style={{ color: colors.textMuted }}>waterdispenser@testupi</Text>
            <Text style={[styles.amount, { color: colors.text }]}>{amount}</Text>
            <Text style={{ color: colors.textMuted }}>{order ? `${order.ml} ml drinking water` : ''}</Text>
          </Card>
          <Card style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <Ionicons name="card-outline" size={22} color={colors.primary} />
            <View style={{ flex: 1 }}>
              <Text style={{ color: colors.text, fontSize: 16 }}>Test Bank ••••1234</Text>
              <Text style={{ color: colors.subtle }}>Savings account</Text>
            </View>
          </Card>
          <Button label={`Pay ${amount}`} onPress={() => setStep('pin')} disabled={!order} />
          <Button label="Cancel" kind="secondary" onPress={cancel} />
        </>
      )}

      {step === 'pin' && (
        <>
          <Card style={{ alignItems: 'center', gap: 10 }}>
            <Text style={{ color: colors.subtle }}>Test Bank ••••1234 · {amount} to Water Dispenser</Text>
            <Text style={{ color: colors.text, fontSize: 18, fontWeight: '600' }}>Enter UPI PIN</Text>
            <View style={styles.dots}>
              {Array.from({ length: Math.max(4, pin.length > 4 ? 6 : 4) }).map((_, i) => (
                <View key={i} style={[styles.dot, { borderColor: colors.primary, backgroundColor: i < pin.length ? colors.primary : 'transparent' }]} />
              ))}
            </View>
            {/* Fixed height, so the keypad never moves when the message appears or clears. */}
            <View style={styles.pinError}>
              {pinError ? <Text style={{ color: colors.bad, textAlign: 'center' }}>{pinError}</Text> : null}
            </View>
            <Text style={{ color: colors.warning, textAlign: 'center', fontSize: 13 }}>
              Test PIN: any 4 or 6 digits. Never enter your real UPI PIN here. (0000 = wrong PIN)
            </Text>
          </Card>
          <View style={styles.pad}>
            {KEYS.map((k) => (
              <Pressable
                key={k}
                onPress={() => press(k)}
                accessibilityRole="button"
                accessibilityLabel={k === 'back' ? 'Delete' : k === 'ok' ? 'Confirm' : k}
                style={({ pressed }) => [styles.key, { backgroundColor: pressed ? colors.primarySoft : colors.card, borderColor: colors.divider }]}
              >
                {k === 'back' ? (
                  <Ionicons name="backspace-outline" size={24} color={colors.text} />
                ) : k === 'ok' ? (
                  <Ionicons name="checkmark-circle" size={30} color={colors.primary} />
                ) : (
                  <Text style={{ color: colors.text, fontSize: 24, fontWeight: '500' }}>{k}</Text>
                )}
              </Pressable>
            ))}
          </View>
        </>
      )}

      {step === 'processing' && (
        <Card style={{ alignItems: 'center', gap: 14, paddingVertical: 32 }}>
          <ActivityIndicator size="large" color={colors.primary} />
          <Text style={{ color: colors.text, fontSize: 17 }}>Processing payment…</Text>
          <Text style={{ color: colors.subtle }}>Do not press back</Text>
        </Card>
      )}

      {step === 'success' && (
        <Card style={{ alignItems: 'center', gap: 8, paddingVertical: 28, backgroundColor: colors.goodSoft }}>
          <Ionicons name="checkmark-circle" size={64} color={colors.good} />
          <Text style={{ color: colors.text, fontSize: 22, fontWeight: '700' }}>Payment successful</Text>
          <Text style={{ color: colors.text, fontSize: 30, fontWeight: '700' }}>{amount}</Text>
          <Text style={{ color: colors.textMuted }}>Paid to Water Dispenser with {app}</Text>
          <Text style={{ color: colors.subtle }}>UPI ref: {txnId} (simulated)</Text>
        </Card>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  banner: { flexDirection: 'row', alignItems: 'center', gap: 10, borderRadius: 12, padding: 10 },
  avatar: { width: 56, height: 56, borderRadius: 28, alignItems: 'center', justifyContent: 'center', marginBottom: 4 },
  amount: { fontSize: 40, fontWeight: '700', marginTop: 6 },
  dots: { flexDirection: 'row', gap: 16, marginVertical: 6 },
  pinError: { minHeight: 44, justifyContent: 'center' },
  dot: { width: 16, height: 16, borderRadius: 8, borderWidth: 2 },
  pad: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: 10 },
  key: { width: '31.5%', height: 60, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, alignItems: 'center', justifyContent: 'center' },
});
