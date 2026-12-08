import { describe, expect, it } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { commandsSince, exitAgent } from './test/appHelpers';
import { renderApp } from './test/renderApp';

describe("the Project dialog's Worktrees tab", () => {
  /** The URL of a project's Worktrees tab. */
  const worktreesOf = (project: string, search = '') =>
    `/projects?${search}detail=${project}&dtab=worktrees`;
  /** Open the app on a project's Worktrees tab. */
  const openWorktrees = (project = 'northwind', search = '') =>
    renderApp({ url: worktreesOf(project, search) });
  const row = (id: string) =>
    document.querySelector(
      `[data-testid="worktree-table"] [data-worktree-id="${id}"]`,
    ) as HTMLElement | null;
  const listedIds = () =>
    within(screen.getByTestId('worktree-table'))
      .getAllByRole('row')
      .map((r) => r.getAttribute('data-worktree-id'))
      .filter(Boolean)
      .sort();

  it("draws the project's open worktrees, including ones with nothing on the desk", async () => {
    await openWorktrees('northwind');

    // Three open of northwind's five; the two closed are held back. No other project's row.
    expect(listedIds()).toEqual(['northwind-alpha', 'northwind-bravo', 'northwind-delta']);
    expect(screen.getByText('3 worktrees')).toBeInTheDocument();
  });

  it('lists the closed worktrees too when the URL says so', async () => {
    await openWorktrees('northwind', 'closed=1&');
    expect(screen.getByRole('radio', { name: 'All' })).toBeChecked();
    expect(listedIds()).toEqual([
      'northwind-alpha',
      'northwind-bravo',
      'northwind-charlie',
      'northwind-delta',
      'northwind-echo',
    ]);
  });

  it('lists a closed worktree only when asked', async () => {
    const user = userEvent.setup();
    await openWorktrees('maelstrom');
    expect(row('maelstrom-charlie')).toBeNull();

    await user.click(screen.getByRole('radio', { name: 'All' }));
    await waitFor(() => expect(row('maelstrom-charlie')).not.toBeNull());
    expect(row('maelstrom-charlie')).toHaveAttribute('data-closed', 'true');
  });

  it('reads the branch, the dirty count and the PR off the world', async () => {
    await openWorktrees('northwind');

    expect(row('northwind-bravo')).toHaveTextContent('feat/db-migrate');
    expect(row('northwind-bravo')).toHaveTextContent('7');
    expect(within(row('northwind-delta')!).getByLabelText(/^PR #118/)).toBeInTheDocument();
  });

  it('reads the remote column from the PR when there is one, and the push when there is not', async () => {
    const { server } = await openWorktrees('maelstrom');
    act(() => {
      server.change({ kind: 'worktree', ids: ['maelstrom-alpha'] }, (w) => {
        const alpha = w.worktrees['maelstrom-alpha']!;
        w.worktrees['maelstrom-alpha'] = { ...alpha, prNumber: 130, prCommits: 4 };
      });
    });

    // `cli.pr_display` reads the same two fields, so the table and the
    // terminal give one reading of one branch.
    const cell = (id: string) => within(row(id)!).getAllByRole('cell')[4]!;
    await waitFor(() => expect(cell('maelstrom-alpha')).toHaveTextContent('4')); // PR open: prCommits
    expect(cell('maelstrom-bravo')).toHaveTextContent('2'); // no PR: pushedCommits
    expect(cell('_main')).toHaveTextContent(''); // neither
  });

  it('offers no close or delete on _main, which holds the main checkout', async () => {
    await openWorktrees('maelstrom');

    const main = within(row('_main')!);
    expect(main.queryByRole('button', { name: 'Close' })).toBeNull();
    expect(main.queryByRole('button', { name: 'More close actions' })).toBeNull();
    expect(main.queryByRole('button', { name: 'Delete' })).toBeNull();
    // It still syncs: _main is a checkout like any other.
    expect(main.getByRole('button', { name: 'Sync' })).toBeInTheDocument();
    expect(main.queryByRole('button', { name: 'More sync actions' })).toBeNull();
  });

  it('closes a worktree: the button rests while the row and the strip show the run', async () => {
    const user = userEvent.setup();
    const { server } = await openWorktrees('northwind');
    // Long enough that the running operation is plain to see.
    server.stepMs = 100;
    exitAgent(server, 'a1f3c9e2');

    const close = await within(row('northwind-alpha')!).findByRole('button', { name: 'Close' });
    await waitFor(() => expect(close).toBeEnabled());
    await user.click(close);
    // The button shows the start alone; the row and the strip carry the run.
    expect(await within(row('northwind-alpha')!).findByText(/^Closing alpha/)).toBeInTheDocument();
    await waitFor(() =>
      expect(within(row('northwind-alpha')!).queryByRole('button', { busy: true })).toBeNull(),
    );
    expect(row('northwind-alpha')).toHaveAttribute('data-operation', 'running');
    expect(screen.getByRole('region', { name: 'Operations now' })).toHaveTextContent(
      'Closing alpha',
    );
    await waitFor(() => expect(row('northwind-alpha')).toBeNull(), { timeout: 2000 });
    await waitFor(() =>
      expect(server.world.operations['op1']).toMatchObject({
        state: 'done',
        words: 'Closed alpha',
      }),
    );
  });

  it('holds the close while an agent runs in the worktree, and says why', async () => {
    const user = userEvent.setup();
    await openWorktrees('northwind');

    const alpha = within(row('northwind-alpha')!);
    expect(alpha.getByRole('button', { name: 'Close' })).toBeDisabled();
    await user.click(alpha.getByRole('button', { name: 'More close actions' }));
    for (const name of ['Shelve', 'Trash', 'Delete']) {
      expect(alpha.getByRole('menuitem', { name })).toHaveAccessibleDescription(
        '1 agent still running in alpha',
      );
    }
  });

  it('links to the changes and offers Merge once the PR is ready', async () => {
    const { server } = await openWorktrees('northwind');

    const delta = () => within(row('northwind-delta')!);
    expect(delta().getByRole('link', { name: 'Changes' })).toBeInTheDocument();
    expect(delta().getByRole('link', { name: /cmux/ })).toBeInTheDocument();
    expect(delta().queryByRole('button', { name: 'Merge' })).toBeNull();
    act(() => {
      server.change({ kind: 'worktree', ids: ['northwind-delta'] }, (w) => {
        w.worktrees['northwind-delta'] = { ...w.worktrees['northwind-delta']!, prState: 'ready' };
      });
    });
    expect(await delta().findByRole('button', { name: 'Merge' })).toBeInTheDocument();
  });

  it('says what the model said when a close is refused', async () => {
    const user = userEvent.setup();
    const { server } = await openWorktrees('maelstrom');
    exitAgent(server, 'b7d2e4a0');

    // maelstrom-alpha has 3 dirty files, which the close refuses.
    const close = within(row('maelstrom-alpha')!).getByRole('button', { name: 'Close' });
    await waitFor(() => expect(close).toBeEnabled());
    await user.click(close);
    // The row says it, not the button: the refusal arrived on the entity, not the reply.
    await waitFor(() =>
      expect(within(row('maelstrom-alpha')!).getByText(/uncommitted changes/)).toBeInTheDocument(),
    );
    expect(within(row('maelstrom-alpha')!).queryByTitle(/uncommitted changes/)).toBeNull();
    expect(server.world.operations['op1']).toMatchObject({
      state: 'refused',
      words: 'Worktree has uncommitted changes',
    });
  });

  it('says what failed when a sync fails', async () => {
    const user = userEvent.setup();
    const { server } = await openWorktrees('northwind');
    server.world.operationFaults['sync:northwind-alpha'] = 'git rebase exited 128';

    await user.click(within(row('northwind-alpha')!).getByRole('button', { name: 'Sync' }));
    await waitFor(() =>
      expect(
        within(row('northwind-alpha')!).getByText(/git rebase exited 128/),
      ).toBeInTheDocument(),
    );
  });

  it('asks before it deletes, and the worktree then leaves the world', async () => {
    const user = userEvent.setup();
    const { server } = await openWorktrees('northwind');
    exitAgent(server, 'a1f3c9e2');

    const alpha = within(row('northwind-alpha')!);
    await waitFor(() => expect(alpha.getByRole('button', { name: 'Close' })).toBeEnabled());
    await user.click(alpha.getByRole('button', { name: 'More close actions' }));
    await user.click(alpha.getByRole('menuitem', { name: 'Delete' }));
    // The question names the worktree and what survives it.
    expect(screen.getByText(/Delete alpha\?/)).toBeInTheDocument();
    expect(row('northwind-alpha')).not.toBeNull();

    const before = server.requests.length;
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete it' }),
    );
    await waitFor(() => expect(row('northwind-alpha')).toBeNull());
    expect(commandsSince(server, before)).toEqual(['DELETE /api/worktrees/northwind-alpha']);
  });

  it('starts a stopped environment, and the button becomes Stop', async () => {
    const user = userEvent.setup();
    await openWorktrees('northwind');

    await user.click(within(row('northwind-alpha')!).getByRole('button', { name: 'Start env' }));
    await waitFor(() =>
      expect(
        within(row('northwind-alpha')!).getByRole('button', { name: 'Stop env' }),
      ).toBeInTheDocument(),
    );
  });

  it('offers Stop, then Restart and the optional services, where an environment runs', async () => {
    const user = userEvent.setup();
    await openWorktrees('northwind');

    const delta = within(row('northwind-delta')!);
    expect(delta.getByRole('button', { name: 'Stop env' })).toBeInTheDocument();
    await user.click(delta.getByRole('button', { name: 'More actions' }));
    expect(delta.getAllByRole('menuitem').map((i) => i.textContent)).toEqual([
      'Stop env',
      'Restart env',
      'Start ladle',
    ]);
    expect(delta.getByRole('link', { name: 'Dev env' })).toHaveAttribute(
      'href',
      '/projects?panel=devenv/northwind-delta/web',
    );
  });

  it('offers Start first where only part of an environment runs', async () => {
    const user = userEvent.setup();
    const { server } = await openWorktrees('northwind');
    act(() => {
      server.change({ kind: 'worktree', ids: ['northwind-delta'] }, (w) => {
        const delta = w.worktrees['northwind-delta']!;
        w.worktrees['northwind-delta'] = { ...delta, env: { ...delta.env!, state: 'partial' } };
      });
    });

    const delta = within(row('northwind-delta')!);
    await waitFor(() =>
      expect(delta.getByRole('button', { name: 'Start env' })).toBeInTheDocument(),
    );
    await user.click(delta.getByRole('button', { name: 'More actions' }));
    expect(delta.getAllByRole('menuitem').map((i) => i.textContent)).toEqual([
      'Start env',
      'Stop env',
      'Restart env',
      'Start ladle',
    ]);
  });

  it('draws a worktree with no env, from a server older than the UI, as stopped', async () => {
    const { server } = await openWorktrees('northwind');
    act(() => {
      server.change({ kind: 'worktree', ids: ['northwind-delta'] }, (w) => {
        delete w.worktrees['northwind-delta']!.env;
      });
    });

    const delta = within(row('northwind-delta')!);
    await waitFor(() =>
      expect(delta.getByRole('button', { name: 'Start env' })).toBeInTheDocument(),
    );
    expect(delta.queryByRole('link', { name: 'Dev env' })).not.toBeInTheDocument();
  });

  it('starts an optional service from the menu, and links it beside the app', async () => {
    const user = userEvent.setup();
    await openWorktrees('northwind');

    const delta = within(row('northwind-delta')!);
    await user.click(delta.getByRole('button', { name: 'More actions' }));
    await user.click(delta.getByRole('menuitem', { name: 'Start ladle' }));

    await waitFor(() => expect(delta.getByRole('link', { name: 'ladle' })).toBeInTheDocument());
    expect(delta.getByRole('link', { name: 'ladle' })).toHaveAttribute(
      'href',
      '/projects?panel=devenv/northwind-delta/ladle',
    );
    expect(delta.getByRole('link', { name: 'web' })).toHaveAttribute(
      'href',
      '/projects?panel=devenv/northwind-delta/web',
    );
    expect(delta.getByText(/Dev env:/).textContent).toBe('Dev env: web · ladle');

    await user.click(delta.getByRole('button', { name: 'More actions' }));
    await user.click(delta.getByRole('menuitem', { name: 'Stop ladle' }));
    await waitFor(() => expect(delta.queryByRole('link', { name: 'ladle' })).toBeNull());
    expect(delta.getByRole('link', { name: 'Dev env' })).toBeInTheDocument();
  });

  it('syncs a worktree with a plain sync', async () => {
    const user = userEvent.setup();
    const { server } = await openWorktrees('northwind');

    await user.click(within(row('northwind-alpha')!).getByRole('button', { name: 'Sync' }));
    await waitFor(() =>
      expect(server.requests).toContainEqual(
        expect.objectContaining({
          method: 'POST',
          path: '/api/worktrees/northwind-alpha/sync',
          body: { mode: 'plain' },
        }),
      ),
    );
  });

  it('offers a squash and an autorepair sync from the sync menu', async () => {
    const user = userEvent.setup();
    const { server } = await openWorktrees('northwind');
    const alpha = within(row('northwind-alpha')!);
    const syncBodies = () =>
      server.requests
        .filter((r) => r.path === '/api/worktrees/northwind-alpha/sync')
        .map((r) => r.body);

    await user.click(alpha.getByRole('button', { name: 'More sync actions' }));
    expect(alpha.getAllByRole('menuitem').map((i) => i.textContent)).toEqual([
      'Sync',
      'Sync & squash',
      'Sync & autorepair',
    ]);
    await user.click(alpha.getByRole('menuitem', { name: 'Sync & squash' }));
    await waitFor(() => expect(syncBodies()).toEqual([{ mode: 'squash' }]));

    await waitFor(() =>
      expect(alpha.getByRole('button', { name: 'More sync actions' })).toBeEnabled(),
    );
    await user.click(alpha.getByRole('button', { name: 'More sync actions' }));
    await user.click(alpha.getByRole('menuitem', { name: 'Sync & autorepair' }));
    await waitFor(() => expect(syncBodies()).toEqual([{ mode: 'squash' }, { mode: 'autorepair' }]));
  });

  it('refuses a sync on a closed worktree, as the server does', async () => {
    const user = userEvent.setup();
    const { server } = await openWorktrees('maelstrom');
    await user.click(screen.getByRole('radio', { name: 'All' }));
    await waitFor(() => expect(row('maelstrom-charlie')).not.toBeNull());

    // A closed worktree holds no branch, so it is offered no sync at all.
    expect(within(row('maelstrom-charlie')!).queryByRole('button', { name: /^Sync/ })).toBeNull();
    // Deleting one is still the point of listing it, and the only thing left to do.
    const charlie = within(row('maelstrom-charlie')!);
    expect(charlie.getByRole('button', { name: 'Delete' })).toBeInTheDocument();
    expect(charlie.queryByRole('button', { name: 'More close actions' })).toBeNull();
    await user.click(charlie.getByRole('button', { name: 'Delete' }));
    const before = server.requests.length;
    await user.click(
      within(screen.getByRole('alertdialog', { name: /Delete charlie\?/ })).getByRole('button', {
        name: 'Delete it',
      }),
    );
    await waitFor(() => expect(row('maelstrom-charlie')).toBeNull());
    expect(commandsSince(server, before)).toEqual(['DELETE /api/worktrees/maelstrom-charlie']);
  });
});
