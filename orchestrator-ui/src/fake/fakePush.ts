import type { PushForm } from '../api/push';
import type { IdleLockEnv } from '../push/idleLock';
import type { PushEnv } from '../push/subscribe';

/** A browser's lock switch, for a test and a story. */
export interface FakeIdleLock extends IdleLockEnv {
  /** How many times the page asked for the Idle Detection permission. */
  asks: number;
}

/** A lock switch whose permission ask gives `answer`. */
export function fakeIdleLock(answer: 'granted' | 'denied' = 'granted'): FakeIdleLock {
  let on = false;
  const lock: FakeIdleLock = {
    asks: 0,
    on: () => on,
    requestPermission: async () => {
      lock.asks += 1;
      return answer;
    },
    setOn: (next) => {
      on = next;
    },
  };
  return lock;
}

/** A browser's push support, for a test and a story. */
export interface FakePushEnv extends PushEnv {
  idleLock: FakeIdleLock | null;
  /** The subscription the push manager holds; `null` for none. */
  subscription: { endpoint: string; unsubscribed: boolean } | null;
  /** How many times the page asked for permission. */
  asks: number;
}

/**
 * A browser that can push. `ios` and `standalone` draw the iPhone states; `permission` is the
 * answer so far, and `answer` what the next ask gives. `form` defaults to a desktop; `idleLock`
 * gives it Idle Detection.
 */
export function fakePushEnv(
  opts: {
    ios?: boolean;
    standalone?: boolean;
    supported?: boolean;
    permission?: NotificationPermission;
    answer?: NotificationPermission;
    form?: PushForm;
    idleLock?: FakeIdleLock;
  } = {},
): FakePushEnv {
  let permission = opts.permission ?? 'default';
  const env: FakePushEnv = {
    supported: opts.supported ?? true,
    ios: opts.ios ?? false,
    standalone: opts.standalone ?? false,
    form: opts.form ?? 'desktop',
    idleLock: opts.idleLock ?? null,
    subscription: null,
    asks: 0,
    permission: () => permission,
    requestPermission: async () => {
      env.asks += 1;
      permission = opts.answer ?? 'granted';
      return permission;
    },
    pushManager: async () => manager,
  };
  const toSubscription = (key: BufferSource | null) => {
    const found = env.subscription!;
    return {
      endpoint: found.endpoint,
      options: { applicationServerKey: key, userVisibleOnly: true },
      toJSON: () => ({ endpoint: found.endpoint, keys: { p256dh: 'p256', auth: 'auth' } }),
      unsubscribe: async () => {
        found.unsubscribed = true;
        env.subscription = null;
        return true;
      },
    } as unknown as PushSubscription;
  };
  let key: ArrayBuffer | null = null;
  const manager = {
    getSubscription: async () => (env.subscription ? toSubscription(key) : null),
    subscribe: async (options: PushSubscriptionOptionsInit) => {
      const given = options.applicationServerKey as Uint8Array;
      key = given.slice().buffer;
      env.subscription = { endpoint: 'https://push.test/fake', unsubscribed: false };
      return toSubscription(key);
    },
  } as unknown as PushManager;
  return env;
}
