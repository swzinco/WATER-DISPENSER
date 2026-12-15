// Load data when a screen opens, then refresh it every `ms` while the screen is visible and `active`.
// Stops when the screen is left (saves battery and data); refreshes again on return. (As in Ri-Gas.)
import { useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { errorText } from './api';

export type Polled<T> = {
  data: T | undefined;
  /** Shown to the customer; the last good data stays on screen. */
  error: string | null;
  /** True only until the first answer. */
  loading: boolean;
  reload: () => Promise<void>;
};

export function usePolling<T>(load: () => Promise<T>, ms: number, active = true): Polled<T> {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const loadRef = useRef(load);
  loadRef.current = load;

  const run = useCallback(async () => {
    try {
      setData(await loadRef.current());
      setError(null);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      run();
      if (!active) return undefined;
      const t = setInterval(run, ms);
      return () => clearInterval(t);
    }, [run, ms, active]),
  );

  return { data, error, loading, reload: run };
}
