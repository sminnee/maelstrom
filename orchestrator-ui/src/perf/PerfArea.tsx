import { Profiler, type ReactNode } from 'react';
import { perfReporter } from './reporter';

/**
 * A Profiler area of the **Perf log**: its commits join each slow input.
 * With perf reporting off, it draws only its children.
 */
export function PerfArea({ id, children }: { id: string; children: ReactNode }) {
  const reporter = perfReporter();
  if (!reporter) return children;
  return (
    <Profiler id={id} onRender={reporter.onRender}>
      {children}
    </Profiler>
  );
}
