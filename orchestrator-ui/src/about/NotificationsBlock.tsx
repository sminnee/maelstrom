import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useApi } from '../api/ApiProvider';
import { keys } from '../api/keys';
import {
  deleteDevice,
  PUSH_KINDS,
  saveDevice,
  testDevice,
  usePushDevice,
  usePushKey,
} from '../api/push';
import type { AttentionKind } from '../protocol/attention';
import {
  browserPushEnv,
  deviceId,
  pushSupport,
  subscribe,
  unsubscribe,
  type PushEnv,
} from '../push/subscribe';
import { AppButton } from '../ui/AppButton';
import { Toggle } from '../ui/Toggle';
import styles from './AboutBox.module.css';

/**
 * A failed tap shows its message on the button, until the next tap: a phone cannot show the
 * `title` that holds it by default.
 */
const SHOW_FAILURE = {
  errorChildren: (err: unknown) => (err instanceof Error ? err.message : 'Failed'),
  errorResetMs: 0,
};

const KIND_LABEL: Record<AttentionKind, string> = {
  question: 'Questions',
  plan_review: 'Plan reviews',
  document_review: 'Document reviews',
  permission: 'Permissions',
  agent_exited: 'Agents that exited',
  ci_failed: 'CI failures',
  login: 'Login prompts',
  secret_unlock: 'Secret store unlocks',
};

/**
 * The About box's **Push notifications** block: turn them on for this device, pick the
 * attention kinds that push, send a test, and, on a desktop with Idle Detection, count the
 * computer as away when its screen locks. `env` and `device` stand in for the browser in
 * a test and a story.
 */
export function NotificationsBlock({
  env: given,
  device: givenDevice,
}: {
  env?: PushEnv;
  device?: string;
}) {
  const [env] = useState(() => given ?? browserPushEnv());
  const [device] = useState(() => givenDevice ?? deviceId());
  const api = useApi();
  const queryClient = useQueryClient();
  const key = usePushKey();
  const saved = usePushDevice(device);
  const [support, setSupport] = useState(() => pushSupport(env));
  const [testWords, setTestWords] = useState('');
  const [lockOn, setLockOn] = useState(() => env.idleLock?.on() ?? false);
  const [lockWords, setLockWords] = useState('');
  const kinds = saved.data ?? null;

  const setKinds = (next: AttentionKind[] | null) =>
    queryClient.setQueryData(keys.push.device(device), next);

  const enable = async () => {
    // First, in the tap: iOS refuses the ask after an await.
    const permission = await env.requestPermission();
    if (permission !== 'granted') {
      setSupport(pushSupport(env));
      return;
    }
    const { key: serverKey } = key.data ?? (await key.refetch()).data!;
    setKinds(await saveDevice(api, device, await subscribe(env, serverKey), PUSH_KINDS, env.form));
  };

  const toggleKind = async (kind: AttentionKind, on: boolean) => {
    const next = PUSH_KINDS.filter((k) => (k === kind ? on : kinds?.includes(k)));
    const { key: serverKey } = key.data!;
    setKinds(await saveDevice(api, device, await subscribe(env, serverKey), next, env.form));
  };

  const toggleLock = async (on: boolean) => {
    const lock = env.idleLock!;
    // First, in the tap: the browser refuses the ask outside one.
    if (on && (await lock.requestPermission()) !== 'granted') {
      setLockWords('The browser refused Idle Detection.');
      return;
    }
    lock.setOn(on);
    setLockOn(on);
    setLockWords('');
  };

  const turnOff = async () => {
    await unsubscribe(env);
    await deleteDevice(api, device);
    setKinds(null);
    setTestWords('');
  };

  const sendTest = async () => {
    const status = await testDevice(api, device);
    setTestWords(
      status >= 200 && status < 300
        ? 'Sent. It shows in a few seconds.'
        : `The push service answered ${status || 'nothing'}.`,
    );
  };

  return (
    <section
      className={styles.block}
      aria-label="Notifications"
      data-testid="about-notifications"
      data-state={support === 'ready' ? (kinds ? 'on' : 'off') : support}
    >
      <span className="eyebrow">Notifications</span>
      {support === 'home-screen' ? (
        <p className={styles.faint}>
          Add maelstrom to the Home Screen first (Share, then Add to Home Screen), and open it from
          there.
        </p>
      ) : support === 'unsupported' ? (
        <p className={styles.faint}>This browser cannot get notifications.</p>
      ) : support === 'denied' ? (
        <p className={styles.faint}>
          Notifications are blocked in settings. Allow them for maelstrom, then open this box again.
        </p>
      ) : saved.isPending || key.isError ? (
        <p className={styles.faint}>{key.isError ? key.error.message : '…'}</p>
      ) : kinds === null ? (
        <>
          <p className={styles.faint}>Get a notification when an item needs you.</p>
          <div>
            <AppButton variant="ghost" onClick={enable} {...SHOW_FAILURE}>
              Enable notifications
            </AppButton>
          </div>
        </>
      ) : (
        <>
          <div className={styles.kinds}>
            {PUSH_KINDS.map((kind) => (
              <Toggle
                key={kind}
                label={KIND_LABEL[kind]}
                on={kinds.includes(kind)}
                onChange={(on) => toggleKind(kind, on)}
              />
            ))}
          </div>
          {env.idleLock && env.form === 'desktop' && (
            <div className={styles.pushActions}>
              <Toggle
                label="Count this computer as away when its screen locks"
                on={lockOn}
                onChange={toggleLock}
              />
              {lockWords && (
                <span className={styles.faint} role="status">
                  {lockWords}
                </span>
              )}
            </div>
          )}
          <div className={styles.pushActions}>
            <AppButton variant="ghost" onClick={sendTest} {...SHOW_FAILURE}>
              Send a test
            </AppButton>
            <AppButton variant="quiet" onClick={turnOff} {...SHOW_FAILURE}>
              Turn off
            </AppButton>
            {testWords && (
              <span className={styles.faint} role="status">
                {testWords}
              </span>
            )}
          </div>
        </>
      )}
    </section>
  );
}
