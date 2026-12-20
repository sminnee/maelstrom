import { createRoot as plainCreateRoot } from 'react-dom/client';
import { entryScript } from '../live/newBuild';
import { matchRoutes } from 'react-router';
import { locAt, screenRoutes } from '../nav/location';
import { startPerfReporter, type EventEntry, type FrameEntry, type PageContext } from './reporter';

/** How long the page waits for the flag before it starts without perf reporting. */
const FLAG_TIMEOUT_MS = 1_000;

/** Whether the server's `ui_perf` config key is on. A failure or a slow reply is off. */
export async function serverPerfFlag(): Promise<boolean> {
  try {
    const response = await fetch('/api/perf/config', {
      signal: AbortSignal.timeout(FLAG_TIMEOUT_MS),
    });
    if (!response.ok) return false;
    const body = (await response.json()) as { enabled?: unknown };
    return body.enabled === true;
  } catch {
    return false;
  }
}

/**
 * Starts the perf reporter when `enabled` is on, and returns the `createRoot` to
 * start the app with. Off: plain React, and no reporter. On: React's profiling
 * build, loaded as its own chunk, and the reporter, which posts with `post`.
 * See docs/dev/orchestrator-ui.md, "Perf log".
 */
export async function startReact(
  enabled: boolean,
  opts: { basename?: string; post?: (body: string, beacon: boolean) => unknown } = {},
): Promise<typeof plainCreateRoot> {
  if (!enabled) return plainCreateRoot;
  const { createRoot } = await import('react-dom/profiling');
  startPerfReporter({
    observeEvents: (feed) =>
      observe('event', (list) => feed(list as unknown as EventEntry[]), { durationThreshold: 16 }),
    observeFrames: (feed) =>
      observe('long-animation-frame', (list) => feed(list as unknown as FrameEntry[])),
    onPageHide: (hidden) => {
      const onHide = () => {
        if (document.visibilityState === 'hidden') hidden();
      };
      document.addEventListener('visibilitychange', onHide);
      return () => document.removeEventListener('visibilitychange', onHide);
    },
    now: () => performance.now(),
    send: (records, beacon) => (opts.post ?? postPerf)(JSON.stringify(records), beacon),
    context: () => pageContext(opts.basename ?? ''),
    global: window as { __maelPerf?: never[] },
  });
  return createRoot;
}

/** Posts a batch to the server; on page hide, as a beacon that outlives the page. */
function postPerf(body: string, beacon: boolean): unknown {
  if (beacon && navigator.sendBeacon('/api/perf', new Blob([body], { type: 'application/json' })))
    return undefined;
  return fetch('/api/perf', {
    method: 'POST',
    body,
    headers: { 'Content-Type': 'application/json' },
    keepalive: beacon,
  });
}

/** Observes one entry type, if this browser has it; returns the stop. */
function observe(
  type: string,
  feed: (entries: PerformanceEntryList) => void,
  extra: Record<string, unknown> = {},
): () => void {
  if (!PerformanceObserver.supportedEntryTypes?.includes(type)) return () => {};
  const observer = new PerformanceObserver((list) => feed(list.getEntries()));
  observer.observe({ type, buffered: true, ...extra } as PerformanceObserverInit);
  return () => observer.disconnect();
}

function pageContext(basename: string): PageContext {
  const path = window.location.pathname.slice(basename.length) || '/';
  const match = matchRoutes(screenRoutes(), path)?.at(-1);
  const loc = match ? locAt(match.route.handle, match.params, window.location.search) : null;
  return {
    version: entryScript(document),
    ua: navigator.userAgent,
    screen: match?.route.path ?? null,
    view: loc?.view ?? null,
    nodes: document.querySelectorAll('[data-testid="task-node"]').length,
    panelTab: loc?.panel?.kind ?? null,
  };
}
