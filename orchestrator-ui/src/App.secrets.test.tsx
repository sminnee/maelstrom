import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { QueryClient } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { startAuthentication } from '@simplewebauthn/browser';
import type * as WebAuthn from '@simplewebauthn/browser';
import { FAKE_PASSPHRASE, secretStoreOf, type FakeServer } from './fake/fakeServer';
import { makeAttention } from './fake/fixtures';
import type { UnlockStart } from './protocol/attention';
import { REVEAL_MS } from './secrets/RevealButton';
import { keys } from './api/keys';
import { renderApp } from './test/renderApp';

// The browser half of a Reveal: the authenticator. The server half is proven against a
// software authenticator in test_orchestrator_secrets.py.
vi.mock('@simplewebauthn/browser', async (original) => ({
  ...(await original<typeof WebAuthn>()),
  browserSupportsWebAuthn: vi.fn(() => true),
  startRegistration: vi.fn(async () => ({ id: 'cred1' })),
  startAuthentication: vi.fn(async () => ({ id: 'cred1' })),
}));

const START: UnlockStart = {
  worktreeId: 'northwind-alpha',
  project: 'northwind',
  nato: 'alpha',
  action: 'start',
  service: null,
};

const RESTART: UnlockStart = { ...START, action: 'restart', service: 'ladle' };

/** Lock the store and raise the Unlock prompt of `starts`, as a refused start does. */
function raiseUnlock(server: FakeServer, { exists = true, starts = [START] } = {}) {
  act(() => {
    server.world.secretStore = { ...secretStoreOf(server.world), exists, locked: true };
    server.change({ kind: 'attention', ids: ['secret-unlock-1'] }, (w) => {
      w.attention['secret-unlock-1'] = makeAttention({
        id: 'secret-unlock-1',
        kind: 'secret_unlock',
        agentId: null,
        taskId: null,
        requestId: null,
        summary: 'Unlock the secret store to start northwind/alpha',
        raisedAt: new Date().toISOString(),
        prompt: { kind: 'secret_unlock', starts },
      });
    });
  });
}

const posted = (server: FakeServer, path: string) =>
  server.requests.filter((r) => r.method === 'POST' && r.path === path);

/** Each query's data and each mutation's variables and data, as one string. */
function cached(queryClient: QueryClient): string {
  return JSON.stringify([
    queryClient
      .getQueryCache()
      .getAll()
      .map((q) => q.state.data),
    queryClient
      .getMutationCache()
      .getAll()
      .map((m) => [m.state.variables, m.state.data]),
  ]);
}

describe('the Unlock prompt', () => {
  it('counts in the attention tag, opens in the prompt dialog, and unlocks and starts', async () => {
    const user = userEvent.setup();
    const { server, queryClient } = await renderApp();
    const before = Number(screen.getByTestId('attention-chip').getAttribute('data-count'));

    raiseUnlock(server, { starts: [START, RESTART] });
    await waitFor(() =>
      expect(screen.getByTestId('attention-chip')).toHaveAttribute('data-count', `${before + 1}`),
    );
    await user.click(screen.getByTestId('attention-chip'));

    const dialog = await screen.findByTestId('prompt-dialog');
    const prompt = within(dialog).getByTestId('unlock-prompt');
    expect(prompt).toHaveTextContent('start northwind/alpha');
    await user.type(within(prompt).getByLabelText('Passphrase'), FAKE_PASSPHRASE);
    await user.click(within(prompt).getByRole('button', { name: 'Unlock and start' }));

    await waitFor(() =>
      expect(posted(server, '/api/worktrees/northwind-alpha/env')).toEqual([
        expect.objectContaining({ body: { action: 'start' } }),
        expect.objectContaining({ body: { action: 'restart', service: 'ladle' } }),
      ]),
    );
    expect(posted(server, '/api/secret-store/unlock')[0]!.body).toEqual({
      passphrase: FAKE_PASSPHRASE,
      create: false,
    });
    // The unlock cleared the prompt, so the dialog closes.
    await waitFor(() => expect(screen.queryByTestId('prompt-dialog')).toBeNull());
    expect(cached(queryClient)).not.toContain(FAKE_PASSPHRASE);
  });

  it('says that a link to a cleared prompt is closed', async () => {
    await renderApp({ url: '/desk/graph?prompt=secret-unlock-gone' });

    expect(await screen.findByTestId('prompt-dialog')).toHaveTextContent('This prompt is closed.');
  });

  it('says why a wrong passphrase fails, and keeps the prompt open', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp({ url: '/needs' });
    raiseUnlock(server);

    const prompt = await screen.findByTestId('unlock-prompt');
    await user.type(within(prompt).getByLabelText('Passphrase'), 'not it');
    await user.click(within(prompt).getByRole('button', { name: 'Unlock and start' }));

    expect(await within(prompt).findByRole('alert')).toHaveTextContent(
      'That passphrase does not open the Secret store.',
    );
    expect(posted(server, '/api/worktrees/northwind-alpha/env')).toEqual([]);
    expect(screen.getByTestId('unlock-prompt')).toBeInTheDocument();
    expect(within(prompt).queryByRole('button', { name: /Unlock with passkey/ })).toBeNull();
  });

  it('creates a store that does not exist, and refuses two passphrases that differ', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp({ url: '/needs' });
    raiseUnlock(server, { exists: false });

    const prompt = await screen.findByTestId('unlock-prompt');
    const create = await within(prompt).findByRole('button', { name: 'Create and start' });
    await user.type(within(prompt).getByLabelText('Passphrase'), 'a long passphrase');
    await user.type(within(prompt).getByLabelText('Passphrase again'), 'a long passphrasf');
    expect(within(prompt).getByRole('alert')).toHaveTextContent('The two passphrases differ.');
    expect(create).toBeDisabled();

    await user.clear(within(prompt).getByLabelText('Passphrase again'));
    await user.type(within(prompt).getByLabelText('Passphrase again'), 'a long passphrase');
    await user.click(create);

    await waitFor(() =>
      expect(posted(server, '/api/secret-store/unlock')[0]!.body).toEqual({
        passphrase: 'a long passphrase',
        create: true,
      }),
    );
  });
});

describe('the Secrets tab', () => {
  const secretsUrl = '/projects?detail=northwind&dtab=secrets';

  /** Seed the store and a worktree's Declared secrets, then read them as a focus does. */
  async function seedSecrets({ server, queryClient }: Awaited<ReturnType<typeof renderApp>>) {
    act(() => seedStore(server));
    await act(() => queryClient.invalidateQueries({ queryKey: keys.secrets.all() }));
  }

  function seedStore(server: FakeServer) {
    const store = secretStoreOf(server.world);
    store.secrets = [
      { name: 'API_KEY', project: 'northwind', setAt: '2026-09-01T00:00:00Z', value: 'v-api' },
      { name: 'SHARED', project: null, setAt: '2026-09-02T00:00:00Z', value: 'v-shared' },
      { name: 'OTHER', project: 'tailspin', setAt: '2026-09-03T00:00:00Z', value: 'v-other' },
    ];
    server.change({ kind: 'worktree', ids: ['northwind-alpha'] }, (w) => {
      w.worktrees['northwind-alpha'] = {
        ...w.worktrees['northwind-alpha']!,
        env: {
          state: 'stopped',
          services: [],
          secrets: [
            { name: 'API_KEY', services: ['web'], optional: false },
            { name: 'TOKEN', services: ['web'], optional: false },
          ],
        },
      };
    });
  }

  it("lists the project's and the global secrets and the missing names", async () => {
    await seedSecrets(await renderApp({ url: secretsUrl }));

    const tab = await screen.findByTestId('secrets-tab');
    await waitFor(() =>
      expect(
        within(tab)
          .getAllByTestId('secret-row')
          .map((r) => r.firstChild!.textContent),
      ).toEqual(['API_KEY', 'SHARED']),
    );
    expect(await within(tab).findByTestId('project-missing-secrets')).toHaveTextContent(
      'Missing secrets: TOKEN',
    );
  });

  it('sets a secret, and removes one after a confirm', async () => {
    const user = userEvent.setup();
    const app = await renderApp({ url: secretsUrl });
    const { server } = app;
    await seedSecrets(app);

    const tab = await screen.findByTestId('secrets-tab');
    await user.click(within(tab).getByRole('button', { name: 'Add secret' }));
    await user.type(within(tab).getByLabelText('Name'), 'TOKEN');
    await user.type(within(tab).getByLabelText('Value'), 'v-token');
    await user.click(within(tab).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(secretStoreOf(server.world).secrets).toContainEqual(
        expect.objectContaining({ name: 'TOKEN', project: 'northwind', value: 'v-token' }),
      ),
    );

    const row = (await within(tab).findAllByTestId('secret-row')).find(
      (r) => r.firstChild!.textContent === 'SHARED',
    )!;
    await user.click(within(row).getByRole('button', { name: 'Remove' }));
    await user.click(await screen.findByRole('button', { name: 'Remove it' }));
    await waitFor(() =>
      expect(secretStoreOf(server.world).secrets.map((s) => s.name)).not.toContain('SHARED'),
    );
  });

  it('reveals a value after a passkey prompt, and hides it after 30 seconds', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const app = await renderApp({ url: secretsUrl });
      await seedSecrets(app);

      const tab = await screen.findByTestId('secrets-tab');
      const row = (await within(tab).findAllByTestId('secret-row'))[0]!;
      await user.click(within(row).getByRole('button', { name: 'Reveal' }));

      expect(await within(row).findByTestId('revealed-value')).toHaveTextContent('v-api');
      expect(cached(app.queryClient)).not.toContain('v-api');
      expect(startAuthentication).toHaveBeenCalledWith({
        optionsJSON: { challenge: 'fake-reveal', rpId: 'localhost' },
      });
      await act(async () => {
        vi.advanceTimersByTime(REVEAL_MS);
      });
      expect(within(row).queryByTestId('revealed-value')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('passkey unlock', () => {
  const SALT = Uint8Array.from({ length: 32 }, (_, i) => i);
  /** A credential whose authenticator gave the PRF output 1, 2, 3. */
  const withPrf = () =>
    vi.mocked(startAuthentication).mockResolvedValueOnce({
      id: 'cred1',
      clientExtensionResults: { prf: { results: { first: new Uint8Array([1, 2, 3]).buffer } } },
    } as unknown as Awaited<ReturnType<typeof startAuthentication>>);

  it('finishes a Secret grant with one touch, and the card goes', async () => {
    const user = userEvent.setup();
    const { server, queryClient } = await renderApp();
    secretStoreOf(server.world).thisPasskey = 'granted';
    await act(() => queryClient.invalidateQueries({ queryKey: keys.secrets.all() }));
    withPrf();

    const card = await screen.findByTestId('finish-passkey-unlock');
    expect(card).toHaveTextContent('Touch your passkey to let it unlock the Secret store.');
    await user.click(within(card).getByRole('button', { name: 'Touch passkey' }));

    await waitFor(() => expect(screen.queryByTestId('finish-passkey-unlock')).toBeNull());
    expect(startAuthentication).toHaveBeenLastCalledWith({
      optionsJSON: expect.objectContaining({
        extensions: { prf: { eval: { first: SALT.buffer } } },
      }),
    });
    expect(posted(server, '/api/secret-store/passkey/finish')[0]!.body).toEqual({
      credential: { id: 'cred1', clientExtensionResults: {} },
      prf: 'AQID',
    });
  });

  it('unlocks with one touch and sends the waiting starts', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp({ url: '/needs' });
    raiseUnlock(server);
    secretStoreOf(server.world).passkeyUnlock = true;
    withPrf();

    const prompt = await screen.findByTestId('unlock-prompt');
    await user.click(
      await within(prompt).findByRole('button', { name: 'Unlock with passkey and start' }),
    );

    await waitFor(() =>
      expect(posted(server, '/api/worktrees/northwind-alpha/env')).toEqual([
        expect.objectContaining({ body: { action: 'start' } }),
      ]),
    );
    expect(posted(server, '/api/secret-store/passkey/unlock')[0]!.body).toMatchObject({
      prf: 'AQID',
    });
  });

  it('says that a passkey with no PRF output cannot unlock, and sends nothing', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp({ url: '/needs' });
    raiseUnlock(server);
    secretStoreOf(server.world).passkeyUnlock = true;

    const prompt = await screen.findByTestId('unlock-prompt');
    await user.click(
      await within(prompt).findByRole('button', { name: 'Unlock with passkey and start' }),
    );

    expect(await within(prompt).findByRole('alert')).toHaveTextContent(
      'This passkey cannot unlock the Secret store. Use the passphrase.',
    );
    expect(posted(server, '/api/secret-store/passkey/unlock')).toEqual([]);
    expect(posted(server, '/api/worktrees/northwind-alpha/env')).toEqual([]);
  });
});

describe('a worktree', () => {
  it('names its missing secrets, and links to the Secrets tab', async () => {
    const user = userEvent.setup();
    const { server, router } = await renderApp({
      url: '/desk/graph/worktree/northwind-alpha',
    });
    act(() => {
      server.change({ kind: 'worktree', ids: ['northwind-alpha'] }, (w) => {
        w.worktrees['northwind-alpha'] = {
          ...w.worktrees['northwind-alpha']!,
          env: {
            state: 'stopped',
            services: [],
            secrets: [{ name: 'TOKEN', services: ['web'], optional: false }],
          },
        };
      });
    });

    const missing = await screen.findByTestId('missing-secrets');
    expect(missing).toHaveTextContent('Missing secrets: TOKEN');
    await user.click(within(missing).getByRole('button', { name: 'Set them' }));

    expect(router.state.location.search).toContain('dtab=secrets');
    expect(await screen.findByTestId('secrets-tab')).toBeInTheDocument();
  });

  it("of a Remote host names no missing secrets: that host's store holds them", async () => {
    const remote = 'cobalt:northwind-echo';
    const { server } = await renderApp({
      scenario: 'remote-host',
      url: `/desk/graph/worktree/${encodeURIComponent(remote)}`,
    });
    act(() => {
      server.change({ kind: 'worktree', ids: [remote] }, (w) => {
        w.worktrees[remote] = {
          ...w.worktrees[remote]!,
          env: {
            state: 'stopped',
            services: [],
            secrets: [{ name: 'TOKEN', services: ['web'], optional: false }],
          },
        };
      });
    });

    expect(await screen.findByTestId('worktree-name')).toHaveTextContent('cobalt / echo');
    // An own worktree's card shows its Missing secrets within this wait.
    await act(() => new Promise((resolve) => setTimeout(resolve, 200)));
    expect(screen.queryByTestId('missing-secrets')).toBeNull();
  });
});
