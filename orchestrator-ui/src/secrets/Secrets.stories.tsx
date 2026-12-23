import type { Story } from '@ladle/react';
import { QueryClient } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { ApiProvider } from '../api/ApiProvider';
import { createFakeServer, emptyFakeWorld, type FakeSecretStore } from '../fake/fakeServer';
import { makeProject, makeWorktree } from '../fake/fixtures';
import type { UnlockDetail } from '../protocol/attention';
import { FinishPasskeyUnlock } from './FinishPasskeyUnlock';
import { SecretsTab } from './SecretsTab';
import { UnlockPrompt } from './UnlockPrompt';

export default { title: 'Secrets / Secret store' };

const PROMPT: UnlockDetail = {
  kind: 'secret_unlock',
  starts: [
    {
      worktreeId: 'northwind-alpha',
      project: 'northwind',
      nato: 'alpha',
      action: 'start',
      service: null,
    },
    {
      worktreeId: 'northwind-bravo',
      project: 'northwind',
      nato: 'bravo',
      action: 'restart',
      service: 'ladle',
    },
  ],
};

const SECRETS: FakeSecretStore['secrets'] = [
  { name: 'API_KEY', project: 'northwind', setAt: '2026-09-01T00:00:00Z', value: 'k' },
  { name: 'SENTRY_DSN', project: null, setAt: '2026-09-02T00:00:00Z', value: 'd' },
];

/** A fake server whose store is `store`, with one worktree that declares `TOKEN`. */
function Board({
  store,
  width,
  children,
}: {
  store: Partial<FakeSecretStore>;
  width: number;
  children: ReactNode;
}) {
  const world = emptyFakeWorld();
  world.projects.northwind = makeProject({ id: 'northwind', name: 'northwind' });
  world.worktrees['northwind-alpha'] = makeWorktree({
    env: {
      state: 'stopped',
      services: [],
      secrets: [
        { name: 'API_KEY', services: ['web'], optional: false },
        { name: 'TOKEN', services: ['web'], optional: false },
      ],
    },
  });
  world.secretStore = {
    exists: true,
    locked: false,
    passkeyUnlock: false,
    thisPasskey: null,
    passphrase: 'p',
    secrets: SECRETS,
    ...store,
  };
  const { api } = createFakeServer({ world });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <ApiProvider api={api} queryClient={queryClient}>
      <div style={{ maxWidth: width, padding: 'var(--u-3)', fontFamily: 'var(--font-ui)' }}>
        {children}
      </div>
    </ApiProvider>
  );
}

/** The Unlock prompt with two waiting starts, at a session panel's width. */
export const UnlockPromptWide: Story = () => (
  <Board store={{ locked: true }} width={560}>
    <UnlockPrompt prompt={PROMPT} />
  </Board>
);

/** On a phone, at 390px. */
export const UnlockPromptNarrow: Story = () => (
  <Board store={{ locked: true }} width={390}>
    <UnlockPrompt prompt={PROMPT} />
  </Board>
);

/** A passkey can unlock the store: Unlock with passkey beside the passphrase. */
export const UnlockPromptPasskey: Story = () => (
  <Board store={{ locked: true, passkeyUnlock: true, thisPasskey: 'unlocks' }} width={560}>
    <UnlockPrompt prompt={PROMPT} />
  </Board>
);

/** On a phone, with passkey unlock. */
export const UnlockPromptPasskeyNarrow: Story = () => (
  <Board store={{ locked: true, passkeyUnlock: true, thisPasskey: 'unlocks' }} width={390}>
    <UnlockPrompt prompt={PROMPT} />
  </Board>
);

/** The card that finishes this browser's Secret grant, at the foot of the screen. */
export const FinishPasskeyUnlockCard: Story = () => (
  <Board store={{ thisPasskey: 'granted' }} width={560}>
    <FinishPasskeyUnlock />
  </Board>
);

/** With no store yet: the passphrase twice, and Create. */
export const UnlockPromptCreate: Story = () => (
  <Board store={{ exists: false, locked: true, secrets: [] }} width={560}>
    <UnlockPrompt prompt={PROMPT} />
  </Board>
);

/** The Secrets tab of an open store: a project and a global Secret, one missing name. */
export const SecretsTabOpen: Story = () => (
  <Board store={{}} width={900}>
    <SecretsTab project="northwind" />
  </Board>
);

/** The Secrets tab of a locked store: the names, and the unlock first. */
export const SecretsTabLocked: Story = () => (
  <Board store={{ locked: true }} width={900}>
    <SecretsTab project="northwind" />
  </Board>
);
