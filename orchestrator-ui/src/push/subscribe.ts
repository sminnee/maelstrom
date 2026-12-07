import { readDevice, saveDevice, type PushForm, type SubscriptionBody } from '../api/push';
import type { ApiClient } from '../api/http';
import { browserIdleLock, type IdleLockEnv } from './idleLock';

/** Where the browser keeps its **Push device** id. */
const DEVICE_KEY = 'mael.pushDevice';

/**
 * What the browser offers for **Push notifications**. A fake stands in for it in a test and a
 * story: see `fakePushEnv`.
 */
export interface PushEnv {
  /** The browser can show a notification and has a push manager. */
  supported: boolean;
  /** An iPhone or an iPad: it pushes only to an app opened from the Home Screen. */
  ios: boolean;
  /** The app runs from the Home Screen, not in a browser tab. */
  standalone: boolean;
  /** The **Device form** of this browser. */
  form: PushForm;
  /** The lock switch, or `null` when the browser has no Idle Detection. */
  idleLock: IdleLockEnv | null;
  permission(): NotificationPermission;
  /** Ask for permission. Call it first in a tap: iOS refuses the ask outside one. */
  requestPermission(): Promise<NotificationPermission>;
  /** The push manager of the service worker. */
  pushManager(): Promise<PushManager>;
}

/** Where push stands in this browser, before the server is asked. */
export type PushSupport = 'unsupported' | 'home-screen' | 'denied' | 'ready';

export function pushSupport(env: PushEnv): PushSupport {
  if (env.ios && !env.standalone) return 'home-screen';
  if (!env.supported) return 'unsupported';
  return env.permission() === 'denied' ? 'denied' : 'ready';
}

/** The browser's own push support. */
export function browserPushEnv(): PushEnv {
  const nav = navigator as Navigator & { standalone?: boolean };
  const supported =
    'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  return {
    supported,
    ios: /iPhone|iPad|iPod/.test(navigator.userAgent),
    standalone:
      nav.standalone === true || window.matchMedia?.('(display-mode: standalone)').matches,
    form: deviceForm(navigator),
    idleLock: browserIdleLock(),
    permission: () => (supported ? Notification.permission : 'denied'),
    requestPermission: () => Notification.requestPermission(),
    pushManager: async () => (await navigator.serviceWorker.ready).pushManager,
  };
}

/** What `deviceForm` reads of `navigator`. */
interface FormClues {
  userAgent: string;
  maxTouchPoints: number;
  userAgentData?: { mobile: boolean };
}

/**
 * A browser's **Device form**. A tablet counts as mobile: an Android tablet's `userAgentData`
 * says it is not mobile, and an iPad's Safari says "Macintosh", so a touch screen gives it away.
 */
export function deviceForm(clues: FormClues): PushForm {
  const ua = clues.userAgent;
  const iPad = /Macintosh/.test(ua) && clues.maxTouchPoints > 1;
  if (iPad || /iPhone|iPad|iPod|Android/.test(ua)) return 'mobile';
  return clues.userAgentData?.mobile ? 'mobile' : 'desktop';
}

/** This browser's **Push device** id, if it has made one. */
export function storedDeviceId(storage: Storage = localStorage): string | null {
  return storage.getItem(DEVICE_KEY);
}

/**
 * This browser's **Push device** id: made once, then kept in local storage. A browser with no
 * push device has one too: its **Presence report** names it. Plain HTTP has no
 * `crypto.randomUUID`, so the id falls back to random bytes.
 */
export function deviceId(storage: Storage = localStorage): string {
  let id = storage.getItem(DEVICE_KEY);
  if (!id) {
    id =
      crypto.randomUUID?.() ??
      Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
        b.toString(16).padStart(2, '0'),
      ).join('');
    storage.setItem(DEVICE_KEY, id);
  }
  return id;
}

/**
 * The browser's subscription for the server's `key`. An old subscription for another key is
 * dropped first: a rotated key needs a new one.
 */
export async function subscribe(env: PushEnv, key: string): Promise<SubscriptionBody> {
  const manager = await env.pushManager();
  const applicationServerKey = fromBase64Url(key);
  let found = await manager.getSubscription();
  if (found && !sameKey(found.options.applicationServerKey, applicationServerKey)) {
    await found.unsubscribe();
    found = null;
  }
  found ??= await manager.subscribe({ userVisibleOnly: true, applicationServerKey });
  return found.toJSON() as SubscriptionBody;
}

export async function unsubscribe(env: PushEnv): Promise<void> {
  const found = await (await env.pushManager()).getSubscription();
  await found?.unsubscribe();
}

/**
 * At app start: send the current subscription and form again, for a device the server knows,
 * so a subscription the browser renewed or a rotated key does not stop the pushes. A device
 * the user turned off stays off.
 */
export async function resyncPush(api: ApiClient, env: PushEnv, id: string): Promise<void> {
  if (pushSupport(env) !== 'ready' || env.permission() !== 'granted') return;
  const kinds = await readDevice(api, id);
  if (kinds === null) return;
  const { key } = await api.get<{ key: string }>('/api/push/key');
  await saveDevice(api, id, await subscribe(env, key), kinds, env.form);
}

function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
  const base64 = text.replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

function sameKey(a: ArrayBuffer | null, b: Uint8Array): boolean {
  if (!a || a.byteLength !== b.byteLength) return false;
  const bytes = new Uint8Array(a);
  return bytes.every((byte, i) => byte === b[i]);
}
