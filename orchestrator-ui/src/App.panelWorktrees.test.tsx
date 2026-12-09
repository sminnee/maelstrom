import { describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import type { FakeServer } from './fake/fakeServer';
import { makeDocument, makeMergeRequest } from './fake/fixtures';
import type { Worktree } from './protocol/entities';
import type { AppRouter } from './nav/router';
import { exitAgent, expanded, putAway, stripKeys, tabStrip, worktreeRow } from './test/appHelpers';
import { clickNode, renderApp } from './test/renderApp';

/** Move the location to a panel tab, as a panel link does. */
const show = (router: AppRouter, panel: string) =>
  act(() => router.navigate(`/desk/graph?panel=${panel}`));
/** NORT-7's session and plan, in northwind alpha; NORT-9's session, in northwind bravo. */
const NORT7 = 'session/a1f3c9e2';
const NORT7_PLAN = 'document/doc-nort7-plan';
const NORT9 = 'session/d9a4c7f1';

const sidebar = () => screen.getByRole('tablist', { name: 'Worktrees' });
const rows = () =>
  within(sidebar())
    .queryAllByRole('tab')
    .map((r) => r.getAttribute('aria-label'));

describe('the panel sidebar groups tabs by worktree', () => {
  it('lists one row per worktree under its project, and shows only the selected one’s tabs', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp({ url: `/desk/graph?panel=${NORT7}` });
    await show(router, NORT7_PLAN);
    await show(router, NORT9);

    expect(within(sidebar()).getByText('northwind')).toBeInTheDocument();
    expect(rows()).toEqual(['northwind alpha', 'northwind bravo']);
    expect(within(sidebar()).getByRole('tab', { selected: true })).toHaveAttribute(
      'aria-label',
      'northwind bravo',
    );
    expect(stripKeys()).toEqual(['session:d9a4c7f1']);
    // The sidebar names the project, so the tab does not.
    expect(within(tabStrip()).getByTestId('tab-chip')).toHaveTextContent(/^NORT-9$/);

    // Back in alpha, the tab last in view there comes back, not the first.
    await user.click(worktreeRow('northwind alpha'));
    expect(stripKeys()).toEqual(['session:a1f3c9e2', 'document:doc-nort7-plan']);
    expect(within(tabStrip()).getByRole('tab', { selected: true })).toHaveAttribute(
      'data-tab-key',
      'document:doc-nort7-plan',
    );
    await user.click(within(tabStrip()).getByRole('tab', { name: /^NORT-7$/ }));
    await user.click(worktreeRow('northwind bravo'));
    await user.click(worktreeRow('northwind alpha'));
    expect(within(tabStrip()).getByRole('tab', { selected: true })).toHaveAttribute(
      'data-tab-key',
      'session:a1f3c9e2',
    );
  });

  it('moves between rows with Up and Down, wrapping at either end', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp({ url: `/desk/graph?panel=${NORT7}` });
    await show(router, NORT9);

    worktreeRow('northwind bravo').focus();
    await user.keyboard('{ArrowDown}');
    expect(worktreeRow('northwind alpha')).toHaveAttribute('aria-selected', 'true');
    expect(worktreeRow('northwind alpha')).toHaveFocus();
    expect(stripKeys()).toEqual(['session:a1f3c9e2']);
    await user.keyboard('{ArrowUp}');
    expect(worktreeRow('northwind bravo')).toHaveAttribute('aria-selected', 'true');
    expect(worktreeRow('northwind bravo')).toHaveFocus();
    expect(stripKeys()).toEqual(['session:d9a4c7f1']);
  });

  it('closes every tab of a worktree from its row, and the row goes', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp({ url: `/desk/graph?panel=${NORT7}` });
    await show(router, NORT7_PLAN);
    await show(router, NORT9);

    await user.click(within(sidebar()).getByRole('button', { name: 'Close northwind alpha' }));
    expect(rows()).toEqual(['northwind bravo']);
    expect(stripKeys()).toEqual(['session:d9a4c7f1']);
  });

  it("shows the worktree and the row of the tab's node in the Task bar, less the tool of the tab in view", async () => {
    const user = userEvent.setup();
    // northwind delta holds NORT-12, PR #118, a running env and a cmux pane.
    const { router } = await renderApp({ url: `/desk/graph?panel=${NORT9}` });
    await show(router, 'session/e5b1d8c3');
    const bar = () => within(screen.getByTestId('task-bar'));
    // The worktree, its branch, its PR, and the task of the tab with its title.
    expect(bar().getByText('delta')).toBeInTheDocument();
    expect(bar().getByTitle('feat/rotate-auth-tokens-for-every-service')).toBeInTheDocument();
    expect(bar().getByRole('link', { name: 'PR #118, CI running' })).toHaveAttribute(
      'href',
      'https://github.com/acme/northwind/pull/118',
    );
    expect(bar().getByRole('button', { name: /^NORT-12 / })).toBeInTheDocument();
    expect(bar().getByText('Rotate auth tokens')).toBeInTheDocument();
    // NORT-12 waits on a document review: Review first, then Changes. The Session tab is in
    // view, so "Open the session" is in no part of the row.
    const row = within(bar().getByTestId('node-commands'));
    expect(row.getByRole('link', { name: 'Review' })).toBeInTheDocument();
    expect(row.getByRole('link', { name: 'Changes' })).toHaveAttribute(
      'href',
      '/desk/graph?panel=changes/northwind-delta',
    );
    expect(row.queryByRole('link', { name: 'Open the session' })).toBeNull();
    await user.click(row.getByRole('button', { name: 'More actions' }));
    expect(screen.queryByRole('menuitem', { name: 'Session' })).toBeNull();
    expect(screen.getByRole('menuitem', { name: 'Open in cmux' })).toBeInTheDocument();
  });

  it("keeps the worktree's own controls on a changes tab of a worktree with two tasks", async () => {
    // northwind bravo holds NORT-9 and NORT-9.1, and 7 dirty files: the tab has no one node.
    await renderApp({ url: '/desk/graph?panel=changes/northwind-bravo' });
    const bar = within(screen.getByTestId('task-bar'));
    expect(bar.getByRole('button', { name: '2 tasks' })).toBeInTheDocument();
    expect(bar.getByRole('link', { name: 'Changes, 7 files' })).toBeInTheDocument();
    expect(bar.getByRole('button', { name: 'Sync' })).toBeInTheDocument();
    expect(bar.getByRole('button', { name: 'Worktree actions' })).toBeInTheDocument();
    expect(bar.queryByTestId('node-commands')).toBeNull();
  });

  it('leaves the first tool out when it opens the tab in view, and still names two tools', async () => {
    // NORT-7's plan review opens its plan: the plan tab is in view.
    await renderApp({ url: `/desk/graph?panel=${NORT7_PLAN}` });
    const row = within(within(screen.getByTestId('task-bar')).getByTestId('node-commands'));
    expect(row.queryByRole('link', { name: 'Review the plan' })).toBeNull();
    expect(row.getByRole('link', { name: 'Open the session' })).toBeInTheDocument();
    expect(row.getByRole('button', { name: 'Start the env' })).toBeInTheDocument();
  });

  it('has a Task bar with no worktree facts on a document tab of a task with no worktree', async () => {
    const { server, router } = await renderApp();
    // NORT-20 is ready to start: it has no agent and no worktree.
    server.change({ kind: 'document', ids: ['nort20-notes'] }, (w) => {
      w.documents['nort20-notes'] = makeDocument({
        id: 'nort20-notes',
        agentId: '',
        taskId: 'NORT-20',
        title: 'Notes',
        status: 'draft',
        source: { type: 'stored', name: 'notes' },
      });
    });
    await show(router, 'document/nort20-notes');
    const bar = within(await screen.findByTestId('task-bar'));
    expect(bar.getByRole('button', { name: /^NORT-20 / })).toBeInTheDocument();
    expect(bar.getByRole('button', { name: 'Start' })).toBeInTheDocument();
    expect(bar.queryByTitle(/^feat\//)).toBeNull();
  });

  it('follows the worktree in view', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp({ url: `/desk/graph?panel=${NORT7}` });
    await show(router, NORT9);
    const bar = () => within(screen.getByTestId('task-bar'));
    expect(bar().getByRole('button', { name: /^NORT-9 / })).toBeInTheDocument();
    // A subagent's session gives its root agent's node.
    await show(router, 'session/d9a4c7f1.1');
    expect(bar().getByRole('button', { name: /^NORT-9 / })).toBeInTheDocument();
    await user.click(worktreeRow('northwind alpha'));
    expect(bar().getByTitle('feat/orders')).toBeInTheDocument();
    expect(bar().getByRole('button', { name: /^NORT-7 / })).toBeInTheDocument();
  });

  it('asks before it trashes a worktree from the menu', async () => {
    const user = userEvent.setup();
    // bravo holds NORT-9 and NORT-9.1, so its changes tab keeps the worktree's own controls.
    const { server } = await renderApp({ url: '/desk/graph?panel=changes/northwind-bravo' });
    exitAgent(server, 'd9a4c7f1');
    exitAgent(server, 'd9a4c7f1.1');
    const bar = within(screen.getByTestId('task-bar'));
    await user.click(bar.getByRole('button', { name: 'Worktree actions' }));
    const menu = within(screen.getByRole('menu', { name: 'Worktree actions' }));
    // Branch and Close are the second column, beside Open and Env.
    const columnOf = (name: string) => menu.getByRole('group', { name }).parentElement;
    expect(columnOf('Close')).toBe(columnOf('Branch'));
    expect(columnOf('Branch')).not.toBe(columnOf('Open'));
    await waitFor(() =>
      expect(menu.getByRole('menuitem', { name: 'Trash' })).not.toHaveAttribute('aria-disabled'),
    );
    const from = server.requests.length;
    await user.click(menu.getByRole('menuitem', { name: 'Trash' }));
    expect(menu.getByRole('alertdialog')).toHaveAccessibleName(/^Trash feat\/db-migrate\?/);
    expect(server.requests.slice(from).filter((r) => r.method !== 'GET')).toEqual([]);
    await user.click(menu.getByRole('button', { name: 'Trash it' }));
    await waitFor(() =>
      expect(
        server.requests.slice(from).some((r) => r.method === 'POST' && /trash/.test(r.path)),
      ).toBe(true),
    );
  });

  it('offers Dismiss in the Task bar, and Off desk closes its tab once it has exited', async () => {
    const user = userEvent.setup();
    const { server, router } = await renderApp({ url: `/desk/graph?panel=${NORT7}` });
    await show(router, NORT9);
    const bar = () => within(screen.getByTestId('task-bar'));
    await user.click(bar().getByRole('button', { name: 'More actions' }));
    expect(screen.getByRole('menuitem', { name: 'Dismiss' })).toBeInTheDocument();
    await user.keyboard('{Escape}');

    exitAgent(server, 'd9a4c7f1');
    await waitFor(() => expect(bar().getByRole('button', { name: 'Resume' })).toBeInTheDocument());

    // Dismiss would close northwind-bravo, which refuses; Off desk alone does not touch it.
    await user.click(bar().getByRole('button', { name: 'More actions' }));
    // The menu names the default chain Dismiss, and says which chain it runs.
    await user.click(screen.getByRole('menuitem', { description: 'Off desk' }));
    // Its own tab goes, and with it its row; the other worktree's tab stays.
    await waitFor(() => expect(rows()).toEqual(['northwind alpha']));
    // The location moves to the tab that takes over once the router has run.
    await waitFor(() => expect(stripKeys()).toEqual(['session:a1f3c9e2']));
  });
});

describe("the Task bar's menu", () => {
  /** NORT-12's session: northwind delta, PR #118 with CI running, no cmux client limits. */
  const DELTA_SESSION = 'session/e5b1d8c3';
  const DIFFERS = 'The local branch differs from the PR. Sync it first.';

  function moveDelta(server: FakeServer, over: Partial<Worktree>) {
    act(() => {
      server.change({ kind: 'worktree', ids: ['northwind-delta'] }, (w) => {
        w.worktrees['northwind-delta'] = { ...w.worktrees['northwind-delta']!, ...over };
      });
    });
  }

  /** Open the Task bar's menu, and give its items. */
  async function openMenu(user: UserEvent) {
    await user.click(
      within(screen.getByTestId('task-bar')).getByRole('button', { name: 'More actions' }),
    );
    return within(screen.getByRole('menu', { name: 'More actions' }));
  }
  const posts = (server: FakeServer, from: number) =>
    server.requests
      .slice(from)
      .filter((r) => r.method === 'POST')
      .map((r) => r.path);

  it('offers Merge PR #N only once the PR is ready, and merges after the confirm', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp({ url: `/desk/graph?panel=${DELTA_SESSION}` });
    // CI is still running, so there is nothing to merge yet.
    expect((await openMenu(user)).queryByRole('menuitem', { name: 'Merge PR #118' })).toBeNull();
    await user.keyboard('{Escape}');

    moveDelta(server, { prState: 'ready' });
    const menu = await openMenu(user);
    const from = server.requests.length;
    await user.click(await menu.findByRole('menuitem', { name: 'Merge PR #118' }));
    // Asking is not merging: nothing is sent until the answer.
    expect(posts(server, from)).toEqual([]);
    const ask = menu.getByRole('alertdialog', { name: 'Merge PR #118 into main?' });
    await user.click(within(ask).getByRole('button', { name: 'Merge' }));
    await waitFor(() =>
      expect(posts(server, from)).toContain('/api/worktrees/northwind-delta/merge-pr'),
    );
  });

  it('offers no Merge on a draft PR, whatever its checks say', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp({ url: `/desk/graph?panel=${DELTA_SESSION}` });
    moveDelta(server, { prState: 'ready', prDraft: true, prAutoMergeAllowed: true });
    // The PR chip shows the draft when the bar has the move.
    await within(screen.getByTestId('task-bar')).findByRole('link', {
      name: /^PR #118, (?!CI running)/,
    });
    const menu = await openMenu(user);
    expect(menu.getByRole('menuitem', { name: 'and squash' })).toBeInTheDocument();
    expect(menu.queryByRole('menuitem', { name: /^Merge/ })).toBeNull();
    expect(menu.queryByRole('menuitem', { name: /auto-merge/ })).toBeNull();
  });

  it.each([
    ['ready', 'Merge PR #118'],
    ['ci-running', 'Turn auto-merge on'],
  ] as const)(
    "holds the %s PR's %s while the local branch differs from the PR",
    async (prState, label) => {
      const user = userEvent.setup();
      const { server } = await renderApp({ url: `/desk/graph?panel=${DELTA_SESSION}` });
      moveDelta(server, { prState, prMatch: 'differ', prAutoMergeAllowed: true });
      const item = await (await openMenu(user)).findByRole('menuitem', { name: label });
      expect(item).toHaveAttribute('aria-disabled', 'true');
      expect(item).toHaveAccessibleDescription(DIFFERS);
    },
  );

  it.each([
    ['passed', 'Merge', 'merge'],
    ['stale', 'Rebase and rebuild', 'rebase'],
    ['failed', 'Rebuild', 'retry'],
  ] as const)('offers a %s Merge request its one action, %s', async (status, label, action) => {
    const user = userEvent.setup();
    const { server } = await renderApp({ url: `/desk/graph?panel=${DELTA_SESSION}` });
    moveDelta(server, { mergeRequest: makeMergeRequest({ task: 'NORT-12', status }) });
    const menu = await openMenu(user);
    const offered = () =>
      ['Merge', 'Rebase and rebuild', 'Rebuild'].filter((name) =>
        menu.queryByRole('menuitem', { name }),
      );
    await waitFor(() => expect(offered()).toEqual([label]));

    const from = server.requests.length;
    await user.click(menu.getByRole('menuitem', { name: label }));
    const ask = menu.queryByRole('alertdialog');
    if (ask) await user.click(within(ask).getByRole('button', { name: 'Merge' }));
    await waitFor(() =>
      expect(posts(server, from)).toContain(`/api/tasks/NORT-12/merge-request/${action}`),
    );
  });

  it('creates the terminal when there is none, and opens it', async () => {
    const user = userEvent.setup();
    // jsdom's `location` cannot be spied on, and it cannot follow `cmux:`.
    const assign = vi.fn();
    vi.stubGlobal('location', { ...window.location, assign });
    // NORT-7's alpha has no cmux pane.
    const { server } = await renderApp({ url: `/desk/graph?panel=${NORT7}` });
    const from = server.requests.length;
    await user.click((await openMenu(user)).getByRole('menuitem', { name: 'Open in cmux' }));
    await waitFor(() =>
      expect(assign).toHaveBeenCalledWith('cmux://workspace/WS-ALPHA/pane/PANE-ALPHA'),
    );
    expect(posts(server, from)).toEqual(['/api/worktrees/northwind-alpha/terminal']);
  });
});

describe("a node's Dismiss closes its tabs", () => {
  /**
   * Open NORT-9's session in bravo, then NORT-7's session, plan and changes in alpha, and
   * expand NORT-7.
   */
  async function openAlphaWork(router: AppRouter) {
    await show(router, NORT9);
    await show(router, NORT7);
    await show(router, NORT7_PLAN);
    await show(router, 'changes/northwind-alpha');
    clickNode('NORT-7');
    expect(stripKeys()).toEqual([
      'session:a1f3c9e2',
      'document:doc-nort7-plan',
      'changes:northwind-alpha',
    ]);
  }
  const nodeCommands = () => within(within(expanded()).getByTestId('node-commands'));

  it('closes its session, its document and the tabs of the worktree it ends', async () => {
    const user = userEvent.setup();
    const { server, router } = await renderApp();
    exitAgent(server, 'a1f3c9e2');
    // NORT-7.1, queued on the same branch, would hold alpha open.
    await putAway(server, 'NORT-7.1');
    await openAlphaWork(router);

    await user.click(nodeCommands().getByRole('button', { name: 'More actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Dismiss' }));
    await waitFor(() => expect(rows()).toEqual(['northwind bravo']));
    await waitFor(() => expect(stripKeys()).toEqual(['session:d9a4c7f1']));
  });

  it('keeps the worktree tabs when it ends no worktree', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp();
    await openAlphaWork(router);

    await user.click(nodeCommands().getByRole('button', { name: 'More actions' }));
    // The close chain is held by NORT-7.1, so Dismiss takes the node off the desk.
    const dismiss = screen.getByRole('menuitem', { name: 'Dismiss' });
    expect(dismiss).toHaveAccessibleDescription('and take off desk');
    await user.click(dismiss);
    await waitFor(() => expect(stripKeys()).toEqual(['changes:northwind-alpha']));
    expect(rows()).toEqual(['northwind alpha', 'northwind bravo']);
  });
});
