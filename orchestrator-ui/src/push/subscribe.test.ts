import { describe, expect, it } from 'vitest';
import { fakePushEnv } from '../fake/fakePush';
import { createFakeServer } from '../fake/fakeServer';
import { resyncPush } from './subscribe';

const DEVICE = 'device-1';

function rig(devices: Record<string, string[]>) {
  const server = createFakeServer();
  server.push.devices = devices;
  const env = fakePushEnv({ permission: 'granted' });
  const writes = () => server.requests.filter((r) => r.method === 'PUT');
  return { server, env, writes };
}

describe('resyncPush, at app start', () => {
  it('sends the subscription again with the kinds the server holds', async () => {
    const { server, env, writes } = rig({ [DEVICE]: ['question'] });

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
