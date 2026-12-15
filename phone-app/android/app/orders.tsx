// Recent orders made on this phone, with their current status from the server.
import { router, useFocusEffect } from 'expo-router';
import React, { useCallback, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { api, type Order } from '../src/api';
import { Card, Header, Screen } from '../src/components/ui';
import { loadOrders, type SavedOrder } from '../src/history';
import { describe, rupees } from '../src/orderText';
import { useTheme } from '../src/theme';

type Item = SavedOrder & { live?: Order };

export default function Orders() {
  const { colors } = useTheme();
  const [items, setItems] = useState<Item[] | null>(null);

  const load = useCallback(async () => {
    const saved = await loadOrders();
    setItems(saved);
    const live = await Promise.all(saved.map((s) => api.order(s.orderId).catch(() => undefined)));
    setItems(saved.map((s, i) => ({ ...s, live: live[i] })));
  }, []);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  return (
    <Screen onRefresh={load}>
      <Header title="Recent orders" onBack={() => router.back()} />
      {items && items.length === 0 ? <Text style={{ color: colors.subtle }}>No orders yet.</Text> : null}
      {(items ?? []).map((it) => (
        <Pressable key={it.orderId} onPress={() => router.push({ pathname: '/order/[id]', params: { id: it.orderId } })}>
          <Card style={styles.item}>
            <View style={{ flex: 1 }}>
              <Text style={[styles.volume, { color: colors.text }]}>
                {it.ml} ml · {rupees(it.amountPaise)}
              </Text>
              <Text style={{ color: colors.subtle }}>
                {new Date(it.createdAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}
              </Text>
            </View>
            <Text style={{ color: colors.textMuted }}>{it.live ? describe(it.live).title : '…'}</Text>
          </Card>
        </Pressable>
      ))}
    </Screen>
  );
}

const styles = StyleSheet.create({
  item: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  volume: { fontSize: 17, fontWeight: '600' },
});
