import { useEffect } from 'react';
import { usePerfLogOn } from '../api/host';
import { startPerfReporting } from './start';

/**
 * Starts the perf reporter when the server keeps a **Perf log**.
 * No cleanup, on purpose: a restart records entries twice. See `startPerfReporting`.
 */
export function usePerfReporting(): void {
  const on = usePerfLogOn();
  useEffect(() => {
    if (on) startPerfReporting();
  }, [on]);
}
