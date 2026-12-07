import { describe, expect, it } from 'vitest';
import { fakePushEnv } from '../fake/fakePush';
import { createFakeServer } from '../fake/fakeServer';
import { deviceForm, resyncPush } from './subscribe';

const DEVICE = 'device-1';

function rig(devices: Record<string, string[]>, form: 'desktop' | 'mobile' = 'desktop') {
  const server = createFakeServer();
  server.push.devices = devices;
  const env = fakePushEnv({ permission: 'granted', form });
  const writes = () => server.requests.filter((r) => r.method === 'PUT');
  return { server, env, writes };
}

describe('resyncPush, at app start', () => {
  it('sends the subscription again with the kinds the server holds, and the form', async () => {
    const { server, env, writes } = rig({ [DEVICE]: ['question'] }, 'mobile');

    await resyncPush(server.api, env, DEVICE);

    expect(writes()).toEqual([
      {
        method: 'PUT',
        path: `/api/push/devices/${DEVICE}`,
        body: {
          subscription: {
            endpoint: 'https://push.test/fake',
            keys: { p256dh: 'p256', auth: 'auth' },
          },
          kinds: ['question'],
          form: 'mobile',
        },
      },
    ]);
  });

  it('leaves a device the user turned off off', async () => {
    const { server, env, writes } = rig({});

    await resyncPush(server.api, env, DEVICE);

    expect(writes()).toEqual([]);
    expect(env.subscription).toBeNull();
  });

  it('subscribes again when the server key changed', async () => {
    const { server, env } = rig({ [DEVICE]: ['question'] });
    await resyncPush(server.api, env, DEVICE);
    const old = env.subscription!;

    server.push.key = `B${'C'.repeat(86)}`;
    await resyncPush(server.api, env, DEVICE);

    expect(old.unsubscribed).toBe(true);
    expect(env.subscription).not.toBe(old);
    expect(env.subscription?.unsubscribed).toBe(false);
  });
});

describe('deviceForm', () => {
  const MAC =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15';
  const WINDOWS_CHROME =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36';
  const IPHONE =
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148';
  const ANDROID_TABLET =
    'Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36';

  it.each([
    [
      'a desktop Chrome',
      { userAgent: WINDOWS_CHROME, maxTouchPoints: 0, userAgentData: { mobile: false } },
      'desktop',
    ],
    ['a Mac Safari', { userAgent: MAC, maxTouchPoints: 0 }, 'desktop'],
    ['an iPad Safari, which says Macintosh', { userAgent: MAC, maxTouchPoints: 5 }, 'mobile'],
    ['an iPhone', { userAgent: IPHONE, maxTouchPoints: 5 }, 'mobile'],
    [
      'an Android phone Chrome',
      { userAgent: WINDOWS_CHROME, maxTouchPoints: 5, userAgentData: { mobile: true } },
      'mobile',
    ],
    [
      'an Android tablet Chrome',
      { userAgent: ANDROID_TABLET, maxTouchPoints: 5, userAgentData: { mobile: false } },
      'mobile',
    ],
  ] as const)('reads %s as %s', (_, clues, form) => {
    expect(deviceForm(clues)).toBe(form);
  });
});
