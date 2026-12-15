// Colours, following the phone's light / dark setting.
import React, { createContext, useContext, useMemo } from 'react';
import { useColorScheme } from 'react-native';

const light = {
  bg: '#F5F9FC',
  card: '#FFFFFF',
  text: '#0F1B24',
  textMuted: '#4A5A66',
  subtle: '#7B8A95',
  divider: '#DCE5EC',
  primary: '#0A6FB8',
  onPrimary: '#FFFFFF',
  primarySoft: '#DCEEFB',
  good: '#2E7D32',
  goodSoft: '#E3F2E4',
  warning: '#B26A00',
  warningSoft: '#FFF1DB',
  bad: '#C62828',
  badSoft: '#FCE4E4',
  disabled: '#E3E8EC',
  onDisabled: '#9AA6AF',
};

export type Colors = typeof light;

const dark: Colors = {
  bg: '#0D1418',
  card: '#152027',
  text: '#E4ECF1',
  textMuted: '#B3C1CB',
  subtle: '#7E8F9B',
  divider: '#24333D',
  primary: '#5DB4F0',
  onPrimary: '#04263F',
  primarySoft: '#123247',
  good: '#6CC070',
  goodSoft: '#16301A',
  warning: '#F0A640',
  warningSoft: '#3A2A10',
  bad: '#F07070',
  badSoft: '#3A1616',
  disabled: '#1F2B33',
  onDisabled: '#5C6C77',
};

type ThemeValue = { colors: Colors; isDark: boolean };
const ThemeContext = createContext<ThemeValue>({ colors: light, isDark: false });

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const isDark = useColorScheme() === 'dark';
  const value = useMemo(() => ({ colors: isDark ? dark : light, isDark }), [isDark]);
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export const useTheme = () => useContext(ThemeContext);
