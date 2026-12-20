/**
 * The perf reporter: it records each slow input and each long frame, with
 * where its time went, and posts the records to the **Perf log**. It runs
 * when the server's `ui_perf` config key is on, and in the fake mode. See
 * docs/dev/orchestrator-ui.md, "Perf log".
 */

/** An input this slow or slower makes an `interaction` record. */
export const SLOW_INPUT_MS = 100;
/** A frame this long or longer, with no slow input in it, makes a `frame` record. */
export const LONG_FRAME_MS = 200;
/** How long a batch waits before it posts. */
export const BATCH_MS = 30_000;
/** How many records `window.__maelPerf` keeps. */
export const KEEP_RECORDS = 200;
/** How long the rings keep commits, frames and measures. */
const RING_MS = 5_000;
/** The most commits or measures a ring keeps, whatever their age. */
const RING_CAP = 500;
/** How long an entry waits for the other entries of its input before the join. */
const SETTLE_MS = 1_000;
/** How far before an input the join looks for world builds and desk layouts. */
const MEASURES_BEFORE_MS = 1_000;

/** One `event` entry of the Event Timing API: the fields the reporter reads. */
export interface EventEntry {
  name: string;
  startTime: number;
  duration: number;
  processingStart: number;
  processingEnd: number;
  interactionId?: number;
  target?: Element | null;
}

/** One script of a Long Animation Frame entry. */
export interface FrameScript {
  invoker?: string;
  sourceFunctionName?: string;
  sourceURL?: string;
  startTime: number;
  duration: number;
  forcedStyleAndLayoutDuration?: number;
}

/** One `long-animation-frame` entry: the fields the reporter reads. */
export interface FrameEntry {
  startTime: number;
  duration: number;
  blockingDuration?: number;
  scripts?: readonly FrameScript[];
}

/** One React commit of a `<PerfArea>`. */
export interface Commit {
  id: string;
  phase: string;
  duration: number;
  /** When the commit ran, on the `performance.now()` clock. */
  at: number;
}

/** One UI timing measure, such as `world.build`. */
export interface Measure {
  name: string;
  start: number;
  duration: number;
}

/** What each record says about the page. */
export interface PageContext {
  version: string | null;
  ua: string;
  screen: string | null;
  view: string | null;
  nodes: number;
  panelTab: string | null;
}

export interface PerfRecord extends PageContext {
  kind: 'interaction' | 'frame';
  /** When it started, on the `performance.now()` clock. */
  start: number;
  duration: number;
  event?: {
    type: string;
    target: { tag: string; testid: string | null; role: string | null } | null;
    inputDelay: number;
    processing: number;
    presentationDelay: number;
  };
  commits: { id: string; phase: string; duration: number }[];
  scripts: {
    invoker: string | null;
    fn: string | null;
    source: string | null;
    duration: number;
    forcedLayout: number;
  }[];
  measures: { name: string; offset: number; duration: number }[];
}

export interface PerfDeps {
  /** Subscribes to the browser's `event` entries; returns the stop. */
  observeEvents: (feed: (entries: readonly EventEntry[]) => void) => () => void;
  /** Subscribes to the browser's long-animation-frame entries; returns the stop. */
  observeFrames: (feed: (entries: readonly FrameEntry[]) => void) => () => void;
  /** Subscribes to page hide; returns the stop. */
  onPageHide: (hidden: () => void) => () => void;
  now: () => number;
  /** Posts a batch. `beacon` is set on page hide. It may reject. */
  send: (records: readonly PerfRecord[], beacon: boolean) => unknown;
  context: () => PageContext;
  /** The object that gets `__maelPerf`. */
  global: { __maelPerf?: PerfRecord[] };
}

export interface PerfReporter {
  /** A `<Profiler>`'s `onRender`. */
  onRender: (
    id: string,
    phase: string,
    actualDuration: number,
    baseDuration: number,
    startTime: number,
    commitTime: number,
  ) => void;
  /** Adds one UI timing measure. */
  measure: (name: string, start: number, end: number) => void;
  /** The commits in the ring now. */
  commits: () => readonly Commit[];
  stop: () => void;
}

let active: PerfReporter | null = null;

/** The running reporter, or `null` when perf reporting is off. */
export const perfReporter = (): PerfReporter | null => active;

const overlaps = (a0: number, a1: number, b0: number, b1: number) => a0 <= b1 && b0 <= a1;

const top = <T extends { duration: number }>(items: T[], n: number): T[] =>
  [...items].sort((a, b) => b.duration - a.duration).slice(0, n);

function describe(target: Element | null | undefined): NonNullable<PerfRecord['event']>['target'] {
  if (!target) return null;
  return {
    tag: target.tagName.toLowerCase(),
    testid: target.closest('[data-testid]')?.getAttribute('data-testid') ?? null,
    role: target.getAttribute('role'),
  };
}

/** Starts the reporter, and makes it the one `perfReporter()` gives. */
export function startPerfReporter(deps: PerfDeps): PerfReporter {
  let commits: Commit[] = [];
  let frames: FrameEntry[] = [];
  let measures: Measure[] = [];
  /** The longest entry of each input, by interaction id, not yet joined. */
  const inputs = new Map<number, EventEntry>();
  let pendingFrames: FrameEntry[] = [];
  /** The windows of recent slow inputs, so a long frame inside one makes no record of its own. */
  let slowWindows: { start: number; end: number }[] = [];
  let batch: PerfRecord[] = [];
  const kept: PerfRecord[] = [];
  deps.global.__maelPerf = kept;
  let settleTimer: ReturnType<typeof setTimeout> | null = null;

  const prune = () => {
    const cutoff = deps.now() - RING_MS;
    commits = commits.filter((c) => c.at >= cutoff);
    frames = frames.filter((f) => f.startTime + f.duration >= cutoff);
    measures = measures.filter((m) => m.start + m.duration >= cutoff);
    slowWindows = slowWindows.filter((w) => w.end >= cutoff);
    // A commit storm can fill 5 s with more than RING_CAP entries: keep the newest half, so the
    // next prune is RING_CAP / 2 entries away and the reporter adds no cost to each commit.
    if (commits.length > RING_CAP) commits = commits.slice(-RING_CAP / 2);
    if (measures.length > RING_CAP) measures = measures.slice(-RING_CAP / 2);
  };

  const joined = (start: number, end: number) => ({
    commits: top(
      commits.filter((c) => overlaps(c.at - c.duration, c.at, start, end)),
      10,
    ).map(({ id, phase, duration }) => ({ id, phase, duration })),
    scripts: top(
      frames
        .filter((f) => overlaps(f.startTime, f.startTime + f.duration, start, end))
        .flatMap((f) => f.scripts ?? []),
      5,
    ).map((s) => ({
      invoker: s.invoker ?? null,
      fn: s.sourceFunctionName ?? null,
      source: s.sourceURL ?? null,
      duration: s.duration,
      forcedLayout: s.forcedStyleAndLayoutDuration ?? 0,
    })),
    measures: measures
      .filter((m) => overlaps(m.start, m.start + m.duration, start - MEASURES_BEFORE_MS, end))
      .map((m) => ({ name: m.name, offset: m.start - start, duration: m.duration })),
  });

  const add = (record: PerfRecord) => {
    batch.push(record);
    kept.push(record);
    if (kept.length > KEEP_RECORDS) kept.splice(0, kept.length - KEEP_RECORDS);
  };

  const settle = () => {
    settleTimer = null;
    const context = deps.context();
    for (const entry of inputs.values()) {
      const end = entry.startTime + entry.duration;
      slowWindows.push({ start: entry.startTime, end });
      add({
        kind: 'interaction',
        ...context,
        start: entry.startTime,
        duration: entry.duration,
        event: {
          type: entry.name,
          target: describe(entry.target),
          inputDelay: entry.processingStart - entry.startTime,
          processing: entry.processingEnd - entry.processingStart,
          presentationDelay: end - entry.processingEnd,
        },
        ...joined(entry.startTime, end),
      });
    }
    inputs.clear();
    for (const frame of pendingFrames) {
      const end = frame.startTime + frame.duration;
      if (slowWindows.some((w) => overlaps(w.start, w.end, frame.startTime, end))) continue;
      add({
        kind: 'frame',
        ...context,
        start: frame.startTime,
        duration: frame.duration,
        ...joined(frame.startTime, end),
      });
    }
    pendingFrames = [];
  };

  const later = () => {
    settleTimer ??= setTimeout(settle, SETTLE_MS);
  };

  const flush = (beacon: boolean) => {
    if (batch.length === 0) return;
    const sending = batch;
    batch = [];
    try {
      void Promise.resolve(deps.send(sending, beacon)).catch(() => {});
    } catch {
      // A failed post drops the batch.
    }
  };

  const stopEvents = deps.observeEvents((entries) => {
    for (const entry of entries) {
      if (!entry.interactionId || entry.duration < SLOW_INPUT_MS) continue;
      const seen = inputs.get(entry.interactionId);
      if (!seen || entry.duration > seen.duration) inputs.set(entry.interactionId, entry);
      later();
    }
  });
  const stopFrames = deps.observeFrames((entries) => {
    prune();
    for (const entry of entries) {
      frames.push(entry);
      if (entry.duration >= LONG_FRAME_MS) {
        pendingFrames.push(entry);
        later();
      }
    }
  });
  const stopHide = deps.onPageHide(() => {
    if (settleTimer) {
      clearTimeout(settleTimer);
      settle();
    }
    flush(true);
  });
  // Without Long Animation Frames (Firefox, Safari), no frame feed calls prune.
  const batchTimer = setInterval(() => {
    prune();
    flush(false);
  }, BATCH_MS);

  const reporter: PerfReporter = {
    onRender: (id, phase, actualDuration, _base, _start, commitTime) => {
      commits.push({ id, phase, duration: actualDuration, at: commitTime });
      if (commits.length > RING_CAP) prune();
    },
    measure: (name, start, end) => {
      measures.push({ name, start, duration: end - start });
      if (measures.length > RING_CAP) prune();
    },
    commits: () => commits,
    stop: () => {
      stopEvents();
      stopFrames();
      stopHide();
      clearInterval(batchTimer);
      if (settleTimer) clearTimeout(settleTimer);
      if (active === reporter) active = null;
    },
  };
  active = reporter;
  return reporter;
}
