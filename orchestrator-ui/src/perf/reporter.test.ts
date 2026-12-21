import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BATCH_MS,
  KEEP_RECORDS,
  startPerfReporter,
  type EventEntry,
  type FrameEntry,
  type PerfRecord,
  type PerfReporter,
} from './reporter';

const CONTEXT = {
  version: '/assets/index-abc.js',
  ua: 'test',
  screen: '/desk/graph',
  view: 'desk',
  nodes: 3,
  panelTab: null,
};

/** A reporter over fake entry feeds, a fake clock and a fake `send`. */
function harness(send: (records: readonly PerfRecord[], beacon: boolean) => unknown = () => {}) {
  let events: (entries: readonly EventEntry[]) => void = () => {};
  let frames: (entries: readonly FrameEntry[]) => void = () => {};
  let hide: () => void = () => {};
  const clock = { now: 0 };
  const global: { __maelPerf?: PerfRecord[] } = {};
  const sent: { records: readonly PerfRecord[]; beacon: boolean }[] = [];
  const reporter = startPerfReporter({
    observeEvents: (feed) => ((events = feed), () => {}),
    observeFrames: (feed) => ((frames = feed), () => {}),
    onPageHide: (hidden) => ((hide = hidden), () => {}),
    now: () => clock.now,
    send: (records, beacon) => {
      sent.push({ records, beacon });
      return send(records, beacon);
    },
    context: () => CONTEXT,
    global,
  });
  /** Feeds entries, then lets the reporter join them. */
  const settle = () => vi.advanceTimersByTime(1_000);
  return {
    reporter,
    events: (e: EventEntry[]) => events(e),
    frames: (e: FrameEntry[]) => frames(e),
    hide: () => hide(),
    clock,
    global,
    sent,
    settle,
  };
}

const click = (startTime: number, duration: number, interactionId = 7): EventEntry => ({
  name: 'click',
  startTime,
  duration,
  processingStart: startTime + 40,
  processingEnd: startTime + duration - 10,
  interactionId,
  target: null,
});

let reporter: PerfReporter | undefined;
beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  reporter?.stop();
  vi.useRealTimers();
});

describe('startPerfReporter', () => {
  it('joins a slow input with the scripts and measures that overlap it', () => {
    const h = harness();
    reporter = h.reporter;
    h.clock.now = 1_200;
    h.reporter.measure('desk.layout', 500, 530);
    h.reporter.measure('world.build', -2_000, -1_990);
    h.frames([
      {
        startTime: 990,
        duration: 160,
        scripts: [
          {
            invoker: 'BUTTON.onclick',
            sourceFunctionName: 'a',
            sourceURL: 'x.js',
            startTime: 1_000,
            duration: 20,
          },
          {
            invoker: 'TimerHandler',
            sourceFunctionName: 'b',
            startTime: 1_030,
            duration: 90,
            forcedStyleAndLayoutDuration: 12,
          },
        ],
      },
    ]);
    const target = document.createElement('span');
    const node = document.createElement('div');
    node.dataset.testid = 'task-node';
    node.setAttribute('role', 'button');
    node.append(target);
    h.events([
      { ...click(1_000, 150), name: 'pointerdown', duration: 120 },
      { ...click(1_000, 150), target },
    ]);
    h.settle();

    expect(h.global.__maelPerf).toEqual([
      {
        kind: 'interaction',
        ...CONTEXT,
        start: 1_000,
        duration: 150,
        event: {
          type: 'click',
          target: { tag: 'span', testid: 'task-node', role: null },
          inputDelay: 40,
          processing: 100,
          presentationDelay: 10,
        },
        scripts: [
          { invoker: 'TimerHandler', fn: 'b', source: null, duration: 90, forcedLayout: 12 },
          { invoker: 'BUTTON.onclick', fn: 'a', source: 'x.js', duration: 20, forcedLayout: 0 },
        ],
        measures: [{ name: 'desk.layout', offset: -500, duration: 30 }],
      },
    ]);
  });

  it('joins an input older than the ring with its scripts, when another frame comes first', () => {
    const h = harness();
    reporter = h.reporter;
    h.clock.now = 8_000;
    h.events([click(1_000, 150)]);
    h.frames([
      {
        startTime: 990,
        duration: 160,
        scripts: [{ invoker: 'boot', startTime: 1_000, duration: 90 }],
      },
    ]);
    h.frames([{ startTime: 7_900, duration: 60 }]);
    h.settle();

    expect(h.global.__maelPerf![0]!.scripts.map((s) => s.invoker)).toEqual(['boot']);
  });

  it('records an input of 100 ms or more, and not one under 100 ms', () => {
    const h = harness();
    reporter = h.reporter;
    h.events([click(0, 99, 1), click(500, 100, 2)]);
    h.settle();

    expect(h.global.__maelPerf!.map((r) => r.start)).toEqual([500]);
  });

  it('records a long frame with no slow input in it, and not one inside a slow input', () => {
    const h = harness();
    reporter = h.reporter;
    h.frames([
      { startTime: 0, duration: 200 },
      { startTime: 2_000, duration: 199 },
      { startTime: 3_000, duration: 300 },
    ]);
    h.events([click(3_050, 200)]);
    h.settle();

    expect(h.global.__maelPerf!.map((r) => [r.kind, r.start])).toEqual([
      ['interaction', 3_050],
      ['frame', 0],
    ]);
  });

  it('posts each batch once per window and on page hide, and drops a failed one', async () => {
    const h = harness(() => Promise.reject(new Error('offline')));
    reporter = h.reporter;
    h.frames([{ startTime: 0, duration: 250 }]);
    h.settle();
    vi.advanceTimersByTime(BATCH_MS);
    vi.advanceTimersByTime(BATCH_MS);
    h.frames([{ startTime: 5_000, duration: 250 }]);
    h.hide();
    await Promise.resolve();

    expect(h.sent.map((s) => [s.records.map((r) => r.start), s.beacon])).toEqual([
      [[0], false],
      [[5_000], true],
    ]);
  });

  it('keeps the last 200 records on __maelPerf', () => {
    const h = harness();
    reporter = h.reporter;
    for (let i = 0; i <= KEEP_RECORDS; i++) h.frames([{ startTime: i * 1_000, duration: 250 }]);
    h.settle();

    expect(h.global.__maelPerf).toHaveLength(KEEP_RECORDS);
    expect(h.global.__maelPerf![0]!.start).toBe(1_000);
  });
});
