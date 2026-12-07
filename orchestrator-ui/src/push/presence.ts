import { useEffect } from 'react';
import { useApi } from '../api/ApiProvider';
import { ApiError, type ApiClient } from '../api/http';
import { reportPresence } from '../api/push';
import { watchScreenLock } from './idleLock';
import { deviceId } from './subscribe';

/** How often an open app reports, input or not. The server counts it offline after 90 s. */
export const PRESENCE_BEAT_MS = 30_000;
/** The shortest time between two reports that input sends. */
export const PRESENCE_INPUT_MS = 15_000;
/** Where a tab keeps its app id: one per tab, so two tabs do not overwrite each other. */
const APP_KEY = 'mael.presenceApp';
const INPUT_EVENTS = ['pointerdown', 'keydown', 'touchstart', 'wheel'] as const;

/** What the presence reporter reads of the browser. A fake stands in for a test. */
export interface PresenceEnv {
  /** Milliseconds, on any clock. */
  now(): number;
  /** The app is in front and has the focus. */
  focused(): boolean;
  /** Call `listener` on focus, blur and visibility change. Returns a stop. */
  onFocusChange(listener: () => void): () => void;
  /** Call `listener` on each input. Returns a stop. */
  onInput(listener: () => void): () => void;
  /** Call `fn` each `ms`. Returns a stop. */
  every(ms: number, fn: () => void): () => void;
  /** Call `listener` with each screen lock change. Returns a stop. */
  watchLock(listener: (locked: boolean) => void): () => void;
}

/**
 * Send the **Presence report** of the open app `app`, on the push device `device`: at start,
 * every `PRESENCE_BEAT_MS`, on a focus or lock change, and on input at most every
 * `PRESENCE_INPUT_MS`. A server with no push stops it. Returns a stop.
 */
export function startPresence(
  api: ApiClient,
  env: PresenceEnv,
  app: string,
  device: string,
): () => void {
  let lastInput = env.now();
  let lastSent = -Infinity;
  let locked = false;
  let stopped = false;
  const send = () => {
    if (stopped) return;
    lastSent = env.now();
    const idleSecs = Math.round((lastSent - lastInput) / 1000);
    reportPresence(api, app, { device, focused: env.focused(), idleSecs, locked }).catch(
      (e: unknown) => {
        if (e instanceof ApiError && e.code === 'push_unavailable') stop();
        else console.debug('presence: report failed', e);
      },
    );
  };
  const stops = [
    env.every(PRESENCE_BEAT_MS, send),
    env.onFocusChange(send),
    env.onInput(() => {
      lastInput = env.now();
      if (lastInput - lastSent >= PRESENCE_INPUT_MS) send();
    }),
    env.watchLock((next) => {
      if (next === locked) return;
      locked = next;
      send();
    }),
  ];
  const stop = () => {
    stopped = true;
    for (const s of stops) s();
  };
  send();
  return stop;
}

/** The browser's focus, input, timers and screen lock. */
export function browserPresenceEnv(): PresenceEnv {
  const listen = (target: EventTarget, events: readonly string[], listener: () => void) => {
    for (const e of events) target.addEventListener(e, listener, { passive: true });
    return () => {
      for (const e of events) target.removeEventListener(e, listener);
    };
  };
  return {
    now: () => Date.now(),
    focused: () => document.visibilityState === 'visible' && document.hasFocus(),
    onFocusChange: (listener) => {
      const stopWindow = listen(window, ['focus', 'blur'], listener);
      const stopDocument = listen(document, ['visibilitychange'], listener);
      return () => {
        stopWindow();
        stopDocument();
      };
    },
    onInput: (listener) => listen(window, INPUT_EVENTS, listener),
    every: (ms, fn) => {
      const timer = setInterval(fn, ms);
      return () => clearInterval(timer);
    },
    watchLock: watchScreenLock,
  };
}

/** This tab's app id: made once per tab, kept in session storage. */
function appId(): string {
  let id = sessionStorage.getItem(APP_KEY);
  if (!id) {
    id = crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    sessionStorage.setItem(APP_KEY, id);
  }
  return id;
}

/** Report this app's presence while it is open, so the server pushes to the device in use. */
export function usePresenceReports(): void {
  const api = useApi();
  useEffect(() => startPresence(api, browserPresenceEnv(), appId(), deviceId()), [api]);
}
