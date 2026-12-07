import { QueryClient } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { ApiProvider } from '../api/ApiProvider';
import { PUSH_KINDS } from '../api/push';
import { fakeIdleLock, fakePushEnv } from '../fake/fakePush';
import { createFakeServer } from '../fake/fakeServer';
import { NotificationsBlock } from './NotificationsBlock';

const DEVICE = 'device-1';
const SUBSCRIPTION = { endpoint: 'https://push.test/fake', keys: { p256dh: 'p256', auth: 'auth' } };

function renderBlock(env = fakePushEnv(), devices: Record<string, string[]> = {}) {
  const server = createFakeServer();
  server.push.devices = devices;
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <ApiProvider api={server.api} queryClient={queryClient}>
      <NotificationsBlock env={env} device={DEVICE} />
    </ApiProvider>,
  );
  const writes = () =>
    server.requests.filter((r) => r.path.startsWith('/api/push/devices') && r.method !== 'GET');
  return { server, env, writes, user: userEvent.setup() };
}

const block = () => screen.getByTestId('about-notifications');

describe('the Notifications block', () => {
  it('asks for permission on Enable, then subscribes and sends every kind', async () => {
    const { env, writes, user } = renderBlock();

    await user.click(await screen.findByRole('button', { name: 'Enable notifications' }));

    await waitFor(() => expect(block()).toHaveAttribute('data-state', 'on'));
    expect(env.asks).toBe(1);
    expect(writes()).toEqual([
      {
        method: 'PUT',
        path: `/api/push/devices/${DEVICE}`,
        body: { subscription: SUBSCRIPTION, kinds: [...PUSH_KINDS], form: 'desktop' },
      },
    ]);
  });

  it('shows the error of a tap that fails, and clears it on the next tap', async () => {
    const { server, user } = renderBlock(fakePushEnv({ permission: 'granted' }), {
      [DEVICE]: ['question'],
    });
    server.refuse(/POST \/api\/push\/devices\/[^/]+\/test/, {
      status: 500,
      code: 'internal',
      message: 'The server could not send the push',
    });

    await user.click(await screen.findByRole('button', { name: 'Send a test' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The server could not send the push',
    );

    server.allow();
    await user.click(screen.getByRole('button', { name: 'The server could not send the push' }));

    expect(await screen.findByRole('status')).toHaveTextContent('Sent.');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says notifications are blocked when the ask is refused', async () => {
    const { writes, user } = renderBlock(fakePushEnv({ answer: 'denied' }));

    await user.click(await screen.findByRole('button', { name: 'Enable notifications' }));

    await waitFor(() => expect(block()).toHaveAttribute('data-state', 'denied'));
    expect(block()).toHaveTextContent('blocked in settings');
    expect(writes()).toEqual([]);
  });

  it('asks an iPhone to add the app to the Home Screen first', () => {
    renderBlock(fakePushEnv({ ios: true, standalone: false }));

    expect(block()).toHaveAttribute('data-state', 'home-screen');
    expect(block()).toHaveTextContent('Add maelstrom to the Home Screen first');
    expect(screen.queryByRole('button', { name: 'Enable notifications' })).toBeNull();
  });

  it('saves a change of the kinds at once', async () => {
    const env = fakePushEnv({ permission: 'granted' });
    const { writes, user } = renderBlock(env, { [DEVICE]: [...PUSH_KINDS] });

    await user.click(await screen.findByRole('switch', { name: 'Questions' }));

    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]!.body).toEqual({
      subscription: SUBSCRIPTION,
      kinds: PUSH_KINDS.filter((k) => k !== 'question'),
      form: 'desktop',
    });
    await waitFor(() =>
      expect(screen.getByRole('switch', { name: 'Questions' })).toHaveAttribute(
        'aria-checked',
        'false',
      ),
    );
  });

  it('unsubscribes and deletes the device on Turn off', async () => {
    const env = fakePushEnv({ permission: 'granted' });
    const { server, writes, user } = renderBlock(env, { [DEVICE]: [...PUSH_KINDS] });
    await user.click(await screen.findByRole('switch', { name: 'Questions' }));
    await waitFor(() => expect(env.subscription).not.toBeNull());

    await user.click(screen.getByRole('button', { name: 'Turn off' }));

    await waitFor(() => expect(block()).toHaveAttribute('data-state', 'off'));
    expect(env.subscription).toBeNull();
    expect(writes().at(-1)).toMatchObject({
      method: 'DELETE',
      path: `/api/push/devices/${DEVICE}`,
    });
    expect(server.push.devices).toEqual({});
  });

  it('reports what the push service answered to a test', async () => {
    const { server, user } = renderBlock(fakePushEnv({ permission: 'granted' }), {
      [DEVICE]: ['question'],
    });
    server.push.testStatus = 400;

    await user.click(await screen.findByRole('button', { name: 'Send a test' }));

    expect(await screen.findByRole('status')).toHaveTextContent('The push service answered 400.');
  });

  it('asks for Idle Detection in the tap of the lock switch, and turns it on', async () => {
    const idleLock = fakeIdleLock('granted');
    const { user } = renderBlock(fakePushEnv({ permission: 'granted', idleLock }), {
      [DEVICE]: ['question'],
    });

    await user.click(await screen.findByRole('switch', { name: LOCK }));

    expect(idleLock.asks).toBe(1);
    expect(idleLock.on()).toBe(true);
    expect(screen.getByRole('switch', { name: LOCK })).toHaveAttribute('aria-checked', 'true');
  });

  it('leaves the lock switch off when the browser refuses Idle Detection', async () => {
    const idleLock = fakeIdleLock('denied');
    const { user } = renderBlock(fakePushEnv({ permission: 'granted', idleLock }), {
      [DEVICE]: ['question'],
    });

    await user.click(await screen.findByRole('switch', { name: LOCK }));

    expect(await screen.findByRole('status')).toHaveTextContent('refused Idle Detection');
    expect(idleLock.on()).toBe(false);
    expect(screen.getByRole('switch', { name: LOCK })).toHaveAttribute('aria-checked', 'false');
  });

  it.each([
    ['without Idle Detection', fakePushEnv({ permission: 'granted' })],
    [
      'on a phone',
      fakePushEnv({ permission: 'granted', form: 'mobile', idleLock: fakeIdleLock() }),
    ],
  ])('has no lock switch %s', async (_, env) => {
    renderBlock(env, { [DEVICE]: ['question'] });

    await screen.findByRole('switch', { name: 'Questions' });
    expect(screen.queryByRole('switch', { name: LOCK })).toBeNull();
  });
});

const LOCK = 'Count this computer as away when its screen locks';
