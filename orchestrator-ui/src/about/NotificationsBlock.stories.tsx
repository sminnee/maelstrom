import type { Story } from '@ladle/react';
import { QueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ApiProvider } from '../api/ApiProvider';
import { PUSH_KINDS } from '../api/push';
import { fakeIdleLock, fakePushEnv } from '../fake/fakePush';
import { createFakeServer } from '../fake/fakeServer';
import { NotificationsBlock } from './NotificationsBlock';

export default { title: 'About / Notifications' };

const DEVICE = 'story-device';

/**
 * The block as the About box draws it, on a fake server and a fake browser. `on` gives the
 * device a subscription on the server. Each story keeps its own server, so a press in one
 * does not leak into the next.
 */
function Block({ env, on = false }: { env: ReturnType<typeof fakePushEnv>; on?: boolean }) {
  const [deps] = useState(() => {
    const server = createFakeServer();
    if (on) server.push.devices[DEVICE] = PUSH_KINDS.filter((k) => k !== 'agent_exited');
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return { server, queryClient };
  });
  return (
    <ApiProvider api={deps.server.api} queryClient={deps.queryClient}>
      <div style={{ width: 560, border: '1px solid var(--hairline)' }}>
        <NotificationsBlock env={env} device={DEVICE} />
      </div>
    </ApiProvider>
  );
}

/** Not turned on: press Enable to see the ask, then the kinds. */
export const Off: Story = () => <Block env={fakePushEnv()} />;

/** On, with every kind but agents that exited. */
export const On: Story = () => <Block env={fakePushEnv({ permission: 'granted' })} on />;

/** On, in a desktop Chromium: the lock switch shows. Its ask is refused. */
export const OnWithLockSwitch: Story = () => (
  <Block env={fakePushEnv({ permission: 'granted', idleLock: fakeIdleLock('denied') })} on />
);

/** An iPhone, in Safari rather than the Home Screen app. */
export const NeedsHomeScreen: Story = () => (
  <Block env={fakePushEnv({ ios: true, standalone: false })} />
);

/** The user said no to the ask. */
export const Blocked: Story = () => <Block env={fakePushEnv({ permission: 'denied' })} />;

/** A browser with no push manager. */
export const Unsupported: Story = () => <Block env={fakePushEnv({ supported: false })} />;
