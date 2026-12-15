// Home: machine status and the three volumes. Tapping Buy creates the order and opens UPI checkout.
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import React, { useState } from 'react';
import { Alert, StyleSheet, Text, View } from 'react-native';
import { api, errorText, type Machine } from '../src/api';
import { Button, Card, Logo, Notice, Screen } from '../src/components/ui';
import { rupees } from '../src/orderText';
import { buy } from '../src/pay';
import { useTheme } from '../src/theme';
import { usePolling } from '../src/usePolling';

export default function Home() {
  const { colors } = useTheme();
  const machine = usePolling(api.machine, 10000);
  const [buying, setBuying] = useState<number | null>(null);
  const m = machine.data;
  // The last answer can be old: while the server can't be reached, the machine's state is unknown.
  const reachable = !machine.error;

  async function onBuy(ml: number) {
    setBuying(ml);
    try {
      const result = await buy(ml, colors.primary);
      if (result.kind === 'paid') {
        router.push({ pathname: '/order/[id]', params: { id: result.order.orderId } });
      } else if (result.kind === 'mock') {
        router.push({ pathname: '/pay/[id]', params: { id: result.order.orderId } });
      } else {
        Alert.alert(
          'Payment not completed',
          `${result.reason}\n\nIf money was taken from your account, the order will update in a moment. You can check it under Recent orders.`,
        );
      }
    } catch (e) {
      Alert.alert('Could not start the order', errorText(e));
      machine.reload();
    } finally {
      setBuying(null);
    }
  }

  return (
    <Screen onRefresh={machine.reload}>
      <Logo subtitle="Water Dispenser" />
      <MachineStatus machine={reachable ? m : undefined} loading={machine.loading} unreachable={!reachable} />
      {machine.error ? <Notice text={machine.error} /> : null}

      {(m?.products ?? []).map((p) => (
        <Card key={p.ml} style={styles.product}>
          <Ionicons name="water" size={36} color={colors.primary} />
          <View style={{ flex: 1 }}>
            <Text style={[styles.volume, { color: colors.text }]}>{p.ml} ml</Text>
            <Text style={{ color: colors.textMuted, fontSize: 16 }}>{rupees(p.amountPaise)}</Text>
          </View>
          <Button
            label="Buy"
            onPress={() => onBuy(p.ml)}
            busy={buying === p.ml}
            disabled={!reachable || !m?.online || buying !== null}
          />
        </Card>
      ))}

      <Text style={{ color: colors.subtle, lineHeight: 20 }}>
        Pay with any UPI app. Go to the machine before you pay: the water starts as soon as the payment is confirmed.
        If the machine cannot dispense, you are refunded automatically.
      </Text>

      <Button label="Recent orders" kind="secondary" onPress={() => router.push('/orders')} />
    </Screen>
  );
}

function MachineStatus({ machine, loading, unreachable }: { machine?: Machine; loading: boolean; unreachable: boolean }) {
  const { colors } = useTheme();
  let text = 'Checking the machine…';
  let color = colors.subtle;
  let bg = colors.disabled;
  if (unreachable) {
    text = 'Machine status unknown: no connection. Ordering is paused.';
    color = colors.warning;
    bg = colors.warningSoft;
  } else if (machine && !machine.online) {
    text = 'Machine offline. Ordering is paused.';
    color = colors.bad;
    bg = colors.badSoft;
  } else if (machine?.busy) {
    text = `Machine online, serving ${machine.ordersWaiting} order${machine.ordersWaiting === 1 ? '' : 's'}. Yours will be next in line.`;
    color = colors.warning;
    bg = colors.warningSoft;
  } else if (machine) {
    text = 'Machine online and ready';
    color = colors.good;
    bg = colors.goodSoft;
  } else if (!loading) {
    text = 'Machine status unknown';
  }
  return (
    <View style={[styles.status, { backgroundColor: bg }]}>
      <View style={[styles.dot, { backgroundColor: color }]} />
      <Text style={{ color, flex: 1 }}>{text}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  product: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  volume: { fontSize: 22, fontWeight: '700' },
  status: { flexDirection: 'row', alignItems: 'center', gap: 10, borderRadius: 12, padding: 12 },
  dot: { width: 10, height: 10, borderRadius: 5 },
});
