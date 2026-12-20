import { perfReporter } from './reporter';

/**
 * Runs `work`, and records it as the UI timing measure `name` when perf
 * reporting is on. Off, it only runs `work`.
 */
export function timed<T>(name: string, work: () => T): T {
  const reporter = perfReporter();
  if (!reporter) return work();
  const start = performance.now();
  try {
    return work();
  } finally {
    const end = performance.now();
    reporter.measure(name, start, end);
    // The DevTools timeline shows it; clear it, so the buffer does not grow.
    performance.measure(name, { start, end });
    performance.clearMeasures(name);
  }
}

/** Records the instant `name` when perf reporting is on. */
export function marked(name: string): void {
  const reporter = perfReporter();
  if (!reporter) return;
  const now = performance.now();
  reporter.measure(name, now, now);
}
