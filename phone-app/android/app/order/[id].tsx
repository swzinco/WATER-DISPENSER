// Order status: polls the server every 2 s until the order reaches a final state.
import { Ionicons } from '@expo/vector-icons';
import { router, useLocalSearchParams } from 'expo-router';
import React from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { api } from '../../src/api';
import { Button, Card, Header, Notice, Screen } from '../../src/components/ui';
import { describe, FINAL, rupees, step, type Tone } from '../../src/orderText';
import { useTheme, type Colors } from '../../src/theme';
import { usePolling } from '../../src/usePolling';

const STEPS = ['Paid', 'Dispensing', 'Done'];

export default function OrderScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { colors } = useTheme();
  const [final, setFinal] = React.useState(false);
  const order = usePolling(() => api.order(id), 2000, !final);
  const o = order.data;

  React.useEffect(() => {
    if (o && FINAL.includes(o.status)) setFinal(true);
  }, [o]);

  const back = () => (router.canGoBack() ? router.back() : router.replace('/'));

  if (!o) {
    return (
      <Screen>
        <Header title="Your order" onBack={back} />
        {order.error ? <Notice text={order.error} /> : <ActivityIndicator color={colors.primary} />}
      </Screen>
    );
  }

  const d = describe(o);
  const current = step(o.status);
  const tone = toneColors(d.tone, colors);

  return (
    <Screen onRefresh={order.reload}>
      <Header title="Your order" onBack={back} />
      <Card style={{ alignItems: 'center', gap: 12, backgroundColor: tone.bg, borderColor: tone.bg }}>
        {final ? (
          <Ionicons name={tone.icon} size={56} color={tone.fg} />
        ) : (
          <ActivityIndicator size="large" color={tone.fg} />
        )}
        <Text style={[styles.title, { color: colors.text }]}>{d.title}</Text>
        <Text style={[styles.message, { color: colors.textMuted }]}>{d.message}</Text>
      </Card>

      {current >= 0 ? (
        <View style={styles.steps}>
          {STEPS.map((label, i) => (
            <View key={label} style={styles.step}>
              <View style={[styles.bar, { backgroundColor: i <= current ? colors.primary : colors.divider }]} />
              <Text style={{ color: i <= current ? colors.text : colors.subtle, fontWeight: i === current ? '700' : '400' }}>
                {label}
              </Text>
            </View>
          ))}
        </View>
      ) : null}

      {order.error ? <Notice text={order.error} /> : null}

      <Card style={{ gap: 6 }}>
        <Row label="Water" value={`${o.ml} ml`} />
        <Row label="Amount" value={rupees(o.amountPaise)} />
        <Row label="Order ID" value={o.orderId} />
      </Card>

      {final ? <Button label="Done" onPress={() => router.replace('/')} /> : null}
    </Screen>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  const { colors } = useTheme();
  return (
    <View style={styles.row}>
      <Text style={{ color: colors.subtle }}>{label}</Text>
      <Text style={{ color: colors.text }} selectable>
        {value}
      </Text>
    </View>
  );
}

function toneColors(tone: Tone, c: Colors) {
  switch (tone) {
    case 'good':
      return { fg: c.good, bg: c.goodSoft, icon: 'checkmark-circle' as const };
    case 'warning':
      return { fg: c.warning, bg: c.warningSoft, icon: 'information-circle' as const };
    case 'bad':
      return { fg: c.bad, bg: c.badSoft, icon: 'alert-circle' as const };
    case 'progress':
      return { fg: c.primary, bg: c.primarySoft, icon: 'water' as const };
    default:
      return { fg: c.subtle, bg: c.card, icon: 'time' as const };
  }
}

const styles = StyleSheet.create({
  title: { fontSize: 24, fontWeight: '700', textAlign: 'center' },
  message: { fontSize: 16, textAlign: 'center', lineHeight: 22 },
  steps: { flexDirection: 'row', gap: 8 },
  step: { flex: 1, gap: 6 },
  bar: { height: 6, borderRadius: 3 },
  row: { flexDirection: 'row', justifyContent: 'space-between', gap: 12 },
});
