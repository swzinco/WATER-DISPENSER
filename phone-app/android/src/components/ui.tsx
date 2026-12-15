import { Ionicons } from '@expo/vector-icons';
import React from 'react';
import { ActivityIndicator, Image, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View, type ViewStyle } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useTheme } from '../theme';

/** Page wrapper: safe area, background, scrolling with optional pull-to-refresh. */
export function Screen({ children, onRefresh }: { children: React.ReactNode; onRefresh?: () => Promise<void> }) {
  const { colors } = useTheme();
  const [refreshing, setRefreshing] = React.useState(false);
  const pull = onRefresh
    ? async () => {
        setRefreshing(true);
        try {
          await onRefresh();
        } finally {
          setRefreshing(false);
        }
      }
    : undefined;
  return (
    <SafeAreaView edges={['top', 'bottom']} style={{ flex: 1, backgroundColor: colors.bg }}>
      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={pull ? <RefreshControl refreshing={refreshing} onRefresh={pull} colors={[colors.primary]} /> : undefined}
      >
        {children}
      </ScrollView>
    </SafeAreaView>
  );
}

/** Title row with an optional back button. */
export function Header({ title, onBack }: { title: string; onBack?: () => void }) {
  const { colors } = useTheme();
  return (
    <View style={styles.header}>
      {onBack ? (
        <Pressable onPress={onBack} hitSlop={12} accessibilityRole="button" accessibilityLabel="Back">
          <Ionicons name="arrow-back" size={24} color={colors.text} />
        </Pressable>
      ) : null}
      <Text style={[styles.title, { color: colors.text }]}>{title}</Text>
    </View>
  );
}

/** Satvam brand logo. The image has a white background, so it always sits on a white panel (also in dark mode). */
export function Logo({ subtitle }: { subtitle?: string }) {
  const { colors } = useTheme();
  return (
    <View style={styles.logoWrap}>
      <View style={[styles.logoPanel, { borderColor: colors.divider }]}>
        <Image
          source={require('../../assets/logo.png')}
          style={styles.logo}
          resizeMode="contain"
          accessibilityRole="image"
          accessibilityLabel="Satvam"
        />
      </View>
      {subtitle ? <Text style={[styles.logoSubtitle, { color: colors.textMuted }]}>{subtitle}</Text> : null}
    </View>
  );
}

export function Card({ children, style }: { children: React.ReactNode; style?: ViewStyle }) {
  const { colors } = useTheme();
  return <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.divider }, style]}>{children}</View>;
}

export function Button({
  label,
  onPress,
  disabled,
  busy,
  kind = 'primary',
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  busy?: boolean;
  kind?: 'primary' | 'secondary';
}) {
  const { colors } = useTheme();
  const off = disabled || busy;
  const bg = off ? colors.disabled : kind === 'primary' ? colors.primary : 'transparent';
  const fg = off ? colors.onDisabled : kind === 'primary' ? colors.onPrimary : colors.primary;
  return (
    <Pressable
      onPress={onPress}
      disabled={off}
      accessibilityRole="button"
      style={({ pressed }) => [
        styles.button,
        { backgroundColor: bg, borderColor: kind === 'secondary' ? colors.primary : bg, opacity: pressed ? 0.85 : 1 },
      ]}
    >
      {busy ? <ActivityIndicator color={fg} /> : <Text style={[styles.buttonText, { color: fg }]}>{label}</Text>}
    </Pressable>
  );
}

/** A one-line notice, e.g. "No connection". */
export function Notice({ text, tone = 'warning' }: { text: string; tone?: 'warning' | 'bad' }) {
  const { colors } = useTheme();
  return (
    <View style={[styles.notice, { backgroundColor: tone === 'bad' ? colors.badSoft : colors.warningSoft }]}>
      <Text style={{ color: tone === 'bad' ? colors.bad : colors.warning }}>{text}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  content: { padding: 20, gap: 16 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8 },
  title: { fontSize: 22, fontWeight: '700' },
  logoWrap: { alignItems: 'center', gap: 6, paddingVertical: 8 },
  logoPanel: { backgroundColor: '#FFFFFF', borderRadius: 16, borderWidth: 1, paddingHorizontal: 20, paddingVertical: 10 },
  logo: { width: 200, height: 54 },
  logoSubtitle: { fontSize: 16, fontWeight: '600' },
  card: { borderRadius: 16, borderWidth: 1, padding: 16 },
  button: { minHeight: 48, borderRadius: 24, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 20 },
  buttonText: { fontSize: 16, fontWeight: '600' },
  notice: { borderRadius: 12, padding: 12 },
});
