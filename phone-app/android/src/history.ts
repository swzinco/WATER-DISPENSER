// The phone remembers the customer's recent order ids (there is no account to look them up by).
import * as SecureStore from 'expo-secure-store';

export type SavedOrder = { orderId: string; ml: number; amountPaise: number; createdAt: string };

const KEY = 'recent_orders';
const MAX = 20;

export async function loadOrders(): Promise<SavedOrder[]> {
  try {
    const raw = await SecureStore.getItemAsync(KEY);
    return raw ? (JSON.parse(raw) as SavedOrder[]) : [];
  } catch {
    return [];
  }
}

export async function saveOrder(o: SavedOrder): Promise<void> {
  const list = (await loadOrders()).filter((x) => x.orderId !== o.orderId);
  await SecureStore.setItemAsync(KEY, JSON.stringify([o, ...list].slice(0, MAX)));
}
