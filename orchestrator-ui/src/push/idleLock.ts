/**
 * The lock switch: count this computer as away when its screen locks. It reads the screen lock
 * through the Idle Detection API, which Chromium alone has.
 */

/** Where the browser keeps the lock switch. The permission itself is the browser's. */
const IDLE_LOCK_KEY = 'mael.idleLock';
/** The window event that says the lock switch changed. */
const IDLE_LOCK_EVENT = 'mael:idle-lock';
/** The smallest threshold `IdleDetector` takes. Only `screenState` is read. */
const IDLE_THRESHOLD_MS = 60_000;

/** The lock switch, as the Notifications block drives it. A fake stands in for a test. */
export interface IdleLockEnv {
  on(): boolean;
  /** Ask for the Idle Detection permission. Call it first in a tap. */
  requestPermission(): Promise<'granted' | 'denied'>;
  setOn(on: boolean): void;
}

interface IdleDetectorLike extends EventTarget {
  screenState: 'locked' | 'unlocked' | null;
  start(opts: { threshold: number; signal: AbortSignal }): Promise<void>;
}

interface IdleDetectorClass {
  new (): IdleDetectorLike;
  requestPermission(): Promise<'granted' | 'denied'>;
}

function detectorClass(): IdleDetectorClass | null {
  return (window as { IdleDetector?: IdleDetectorClass }).IdleDetector ?? null;
}

function lockOn(): boolean {
  return localStorage.getItem(IDLE_LOCK_KEY) === 'on';
}

/** The browser's lock switch, or `null` when it has no `IdleDetector`. */
export function browserIdleLock(): IdleLockEnv | null {
  const Detector = detectorClass();
  if (!Detector) return null;
  return {
    on: lockOn,
    requestPermission: () => Detector.requestPermission(),
    setOn: (on) => {
      if (on) localStorage.setItem(IDLE_LOCK_KEY, 'on');
      else localStorage.removeItem(IDLE_LOCK_KEY);
      window.dispatchEvent(new Event(IDLE_LOCK_EVENT));
    },
  };
}

/**
 * Call `listener` with each change of the screen lock, while the lock switch is on and the
 * permission is granted. A switch turned off reports `false`. Returns a stop.
 */
export function watchScreenLock(listener: (locked: boolean) => void): () => void {
  let abort: AbortController | null = null;
  const sync = async () => {
    abort?.abort();
    abort = null;
    const Detector = detectorClass();
    if (!Detector || !lockOn()) {
      listener(false);
      return;
    }
    const controller = new AbortController();
    abort = controller;
    try {
      const detector = new Detector();
      detector.addEventListener('change', () => listener(detector.screenState === 'locked'));
      await detector.start({ threshold: IDLE_THRESHOLD_MS, signal: controller.signal });
    } catch (e) {
      // No permission: the user revoked it after the switch went on.
      console.debug('presence: no screen lock', e);
    }
  };
  const onSwitch = () => void sync();
  // Another tab's switch changes local storage.
  const onStorage = (e: StorageEvent) => e.key === IDLE_LOCK_KEY && onSwitch();
  void sync();
  window.addEventListener(IDLE_LOCK_EVENT, onSwitch);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(IDLE_LOCK_EVENT, onSwitch);
    window.removeEventListener('storage', onStorage);
    abort?.abort();
  };
}
