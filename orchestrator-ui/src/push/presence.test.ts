import { describe, expect, it } from 'vitest';
import { createFakeServer } from '../fake/fakeServer';
import { PRESENCE_BEAT_MS, PRESENCE_INPUT_MS, startPresence, type PresenceEnv } from './presence';

const APP = 'tab-1';
const DEVICE = 'device-1';

/** A browser whose clock, focus, input and lock the test drives. */
function fakePresenceEnv() {
  const state = { time: 0, hasFocus: true };
  const focusListeners: (() => void)[] = [];
  const inputListeners: (() => void)[] = [];
  const lockListeners: ((locked: boolean) => void)[] = [];
  const beats: (() => void)[] = [];
  const browser: PresenceEnv = {
    now: () => state.time,
    focused: () => state.hasFocus,
    onFocusChange: (l) => (focusListeners.push(l), () => {}),
    onInput: (l) => (inputListeners.push(l), () => {}),
    every: (_ms, fn) => {
      beats.push(fn);
      return () => {};
    },
    watchLock: (l) => (lockListeners.push(l), () => {}),
  };
  return {
    browser,
    beats,
    set time(ms: number) {
      state.time = ms;
    },
    focus(on: boolean) {
      state.hasFocus = on;
      for (const l of focusListeners) l();
    },
    input() {
      for (const l of inputListeners) l();
    },
    lock(locked: boolean) {
      for (const l of lockListeners) l(locked);
    },
  };
}

function rig() {
  const server = createFakeServer();
  const env = fakePresenceEnv();
  const reports = () =>
    server.requests
      .filter((r) => r.path === `/api/push/presence/${APP}`)
      .map((r) => r.body as { focused: boolean; idleSecs: number; locked: boolean });
  const stop = startPresence(server.api, env.browser, APP, DEVICE);
  return { server, env, reports, stop };
}

describe('startPresence', () => {
  it('reports at start, on blur and on focus', () => {
    const { env, reports } = rig();

    env.focus(false);
    env.focus(true);

    expect(reports().map((r) => r.focused)).toEqual([true, false, true]);
    expect(reports()[0]).toEqual({
      device: DEVICE,
      focused: true,
      idleSecs: 0,
      locked: false,
    });
  });

  it('reports input at most every 15 s', () => {
    const { env, reports } = rig();

    env.time = PRESENCE_INPUT_MS - 1;
    env.input();
    env.time = PRESENCE_INPUT_MS;
    env.input();
    env.time = PRESENCE_INPUT_MS + 1;
    env.input();

    expect(reports()).toHaveLength(2);
  });

  it('counts idleSecs from the last input', () => {
    const { env, reports } = rig();

    env.time = 5_000;
    env.input();
    env.time = 5_000 + PRESENCE_BEAT_MS;
    env.beats[0]!();

    expect(reports().at(-1)!.idleSecs).toBe(PRESENCE_BEAT_MS / 1000);
  });

  it('reports a lock change as locked', () => {
    const { env, reports } = rig();

    env.lock(true);
    env.lock(true);

    expect(reports().map((r) => r.locked)).toEqual([false, true]);
  });

  it('stops on a server with no push', async () => {
    const { server, env, reports } = rig();
    server.refuse(/PUT \/api\/push\/presence/, {
      status: 409,
      code: 'push_unavailable',
      message: 'Push notifications are not set up',
    });

    env.focus(false);
    await new Promise((r) => setTimeout(r, 0));
    server.allow();
    env.focus(true);

    expect(reports()).toHaveLength(2);
  });

  it('keeps reporting after another failure', async () => {
    const { server, env, reports } = rig();
    server.refuse(/PUT \/api\/push\/presence/, {
      status: 500,
      code: 'internal',
      message: 'boom',
    });

    env.focus(false);
    await new Promise((r) => setTimeout(r, 0));
    server.allow();
    env.focus(true);

    expect(reports()).toHaveLength(3);
  });
});
