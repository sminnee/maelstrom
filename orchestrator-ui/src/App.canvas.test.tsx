import type { DeskBody } from './api/desk';
import { keys } from './api/keys';
import { deskIdForTask } from './protocol/deskId';
import { describe, expect, it } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { act } from 'react';
import userEvent from '@testing-library/user-event';
import { askQuestion } from './fake/moves';
import {
  chipCount,
  commandsSince,
  exitAgent,
  isShowing,
  listChips,
  nodeState,
  openSession,
  paneItem,
  putAway,
} from './test/appHelpers';
import { offeredProjects, openFilter, projectPick, toggleProjects } from './test/appHelpers';
import { clickNode, renderApp } from './test/renderApp';
import { seedWorld } from './fake/seedWorld';
import { makeAgent, makeTask, makeWorktree } from './fake/fixtures';
import type { FakeServer } from './fake/fakeServer';
import { faultKey } from './fake/operations';

/**
 * The card's own commands. A follows row has an Off desk button of its own, so
 * the card's end-of-work control is found here, not in the whole card.
 */
const commands = (card: HTMLElement) => within(within(card).getByTestId('node-commands'));
/** An open tab in the panel's strip, by key. */
const openTab = (key: string) => document.querySelector(`[data-tab-key="${key}"]`);
/** A node on the board, by its task id. */
const nodeEl = (taskId: string) =>
  document.querySelector<HTMLElement>(`[data-task-id="${taskId}"]`);

/** The "End the work" group of the open menu in `card`. */
const endTheWork = (card: HTMLElement) =>
  within(within(card).getByRole('group', { name: 'End the work' }));

/** The ways to end the work in the open menu of `card`, in order. Cancel the task is not one. */
function menuLabels(card: HTMLElement): (string | null)[] {
  return endTheWork(card)
    .getAllByRole('menuitem')
    .map((i) => i.getAttribute('aria-label'))
    .filter((label) => label !== 'Cancel the task');
}

/** The body of each Dismiss the server was sent since `from`. */
function dismissBodies(server: FakeServer, from: number): unknown[] {
  return server.requests
    .slice(from)
    .filter((r) => r.method === 'POST' && r.path.endsWith('/dismiss'))
    .map((r) => r.body);
}

/** Open the card's own menu. The env control in the worktree area has a menu of the same name. */
async function openMenu(user: ReturnType<typeof userEvent.setup>, card: HTMLElement) {
  await user.click(commands(card).getByRole('button', { name: 'More actions' }));
}

/** The chain Dismiss runs: the detail of the Dismiss item of "End the work". */
async function dismissRuns(
  user: ReturnType<typeof userEvent.setup>,
  card: HTMLElement,
): Promise<string> {
  await openMenu(user, card);
  // Read the description before Escape closes the menu.
  const runs = computeDescription(endTheWork(card).getByRole('menuitem', { name: 'Dismiss' }));
  await user.keyboard('{Escape}');
  return runs;
}

/** The accessible description of `el`: the text its `aria-describedby` names. */
function computeDescription(el: HTMLElement): string {
  const id = el.getAttribute('aria-describedby');
  return (id && document.getElementById(id)?.textContent) || '';
}

/** Pick Dismiss from the card's menu. */
async function dismiss(user: ReturnType<typeof userEvent.setup>, card: HTMLElement) {
  await openMenu(user, card);
  await user.click(endTheWork(card).getByRole('menuitem', { name: 'Dismiss' }));
}

describe('App', () => {
  it('renders the app title beside the mark', async () => {
    await renderApp();
    const title = screen.getByRole('heading', { name: 'maelstrom' });
    // The brand mark is decorative.
    expect(title.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
  });

  it('leaves Space to scroll the desk, as the canvas has no pan key', async () => {
    await renderApp();
    expect(fireEvent.keyDown(screen.getByTestId('canvas-view'), { key: ' ', code: 'Space' })).toBe(
      true,
    );
  });

  it('steps the zoom of the desk from the zoom tools', async () => {
    const user = userEvent.setup();
    await renderApp();
    const zoom = within(screen.getByRole('group', { name: 'Zoom' }));
    const view = screen.getByTestId('canvas-view');
    expect(zoom.getByRole('status', { name: 'Zoom level' })).toHaveTextContent('100%');

    await user.click(zoom.getByRole('button', { name: 'Zoom out' }));
    expect(zoom.getByRole('status', { name: 'Zoom level' })).toHaveTextContent('80%');
    expect(view.style.getPropertyValue('--desk-zoom')).toBe('0.8');

    await user.click(zoom.getByRole('button', { name: 'Zoom in' }));
    await user.click(zoom.getByRole('button', { name: 'Zoom in' }));
    expect(zoom.getByRole('status', { name: 'Zoom level' })).toHaveTextContent('125%');
  });

  it('says the desk is empty, and draws no graph, when nothing is on it', async () => {
    await renderApp({ scenario: 'empty' });
    expect(await screen.findByText('Nothing on the desk.')).toBeInTheDocument();
    expect(screen.queryByTestId('worktree-box')).not.toBeInTheDocument();
    expect(screen.queryByTestId('desk-world')).not.toBeInTheDocument();
  });

  it('draws the graph for a desk that holds only a worktree that can close', async () => {
    const { server } = await renderApp({ scenario: 'empty' });
    await screen.findByText('Nothing on the desk.');
    server.change({ kind: 'worktree', ids: ['northwind-alpha'] }, (w) => {
      w.worktrees['northwind-alpha'] = makeWorktree({ id: 'northwind-alpha' });
    });
    expect(await screen.findByRole('group', { name: 'Can close, northwind' })).toBeInTheDocument();
    expect(screen.queryByText('Nothing on the desk.')).not.toBeInTheDocument();
  });

  it('says the filters match nothing, not that the desk is empty, when they hide every node', async () => {
    await renderApp({ url: '/desk/graph?q=no-such-task' });
    expect(await screen.findByText('Nothing matches the filters.')).toBeInTheDocument();
  });

  it('renders one node per task on the desk, and one per free agent', async () => {
    await renderApp();
    const world = seedWorld().world;
    const tasks = Object.values(world.tasks)
      .filter((t) => t.status !== 'template' && deskIdForTask(t.id) in world.desk)
      .map((t) => t.id);
    const free = Object.values(world.agents)
      .filter((a) => !a.taskId)
      .map((a) => a.id);
    const rendered = (await screen.findAllByTestId('task-node'))
      .map((n) => n.getAttribute('data-task-id'))
      .sort();
    expect(rendered).toEqual([...tasks, ...free].sort());
  });

  it('dismisses a live agent that shares its worktree with a stop, and sends no close', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    clickNode('f2c6a9d4');
    const card = screen.getByRole('dialog', { name: 'bravo · feat/task-index' });

    // c3e8f1b5 still runs in maelstrom-bravo, so Dismiss does not close it.
    expect(await dismissRuns(user, card)).toBe('and take off desk');
    const before = server.requests.length;
    await dismiss(user, card);
    await waitFor(() =>
      expect(document.querySelector('[data-task-id="f2c6a9d4"]')).not.toBeInTheDocument(),
    );
    // One Dismiss: the server stops the agent, then takes it off the desk.
    expect(commandsSince(server, before)).toEqual(['POST /api/desk/agent:f2c6a9d4/dismiss']);
    expect(dismissBodies(server, before)).toEqual([{ chain: 'terminate' }]);
    expect(
      screen.queryByRole('dialog', { name: 'bravo · feat/task-index' }),
    ).not.toBeInTheDocument();
  });

  it('dismisses a stopped agent that shares its worktree with Off desk alone', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    clickNode('f2c6a9d4');
    const card = screen.getByRole('dialog', { name: 'bravo · feat/task-index' });

    server.change({ kind: 'agent', ids: ['f2c6a9d4'] }, (w) => {
      w.agents['f2c6a9d4'] = { ...w.agents['f2c6a9d4']!, state: 'exited', exitCode: 0 };
    });
    await waitFor(() => expect(nodeState('f2c6a9d4')).not.toBe('working'));
    await openMenu(user, card);
    // Dismiss comes first, and its detail names the chain it runs. Each other chain is an
    // option below it.
    expect(menuLabels(card)).toEqual([
      'Dismiss',
      'and close bravo',
      'and shelve the branch',
      'and trash the branch',
      'and ignore the branch',
    ]);
    expect(endTheWork(card).getByRole('menuitem', { name: 'Dismiss' })).toHaveAccessibleDescription(
      'Off desk',
    );
    // c3e8f1b5 still runs in maelstrom-bravo.
    for (const name of [
      'and close bravo',
      'and shelve the branch',
      'and trash the branch',
      'and ignore the branch',
    ]) {
      expect(within(card).getByRole('menuitem', { name })).toHaveAttribute('aria-disabled', 'true');
    }
    await user.keyboard('{Escape}');

    expect(document.querySelector('[data-task-id="f2c6a9d4"]')).toBeInTheDocument();
    const before = server.requests.length;
    await dismiss(user, card);
    await waitFor(() =>
      expect(document.querySelector('[data-task-id="f2c6a9d4"]')).not.toBeInTheDocument(),
    );
    expect(commandsSince(server, before)).toEqual(['DELETE /api/desk/agent:f2c6a9d4']);
  });

  it('takes a task with no agent off the desk from its own card', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    clickNode('NORT-9.1');
    const card = screen.getByRole('dialog', { name: 'Watch the migration PR' });

    const before = server.requests.length;
    // Dismiss is beside the first tool of a queued task.
    await user.click(commands(card).getByRole('button', { name: 'Dismiss' }));
    await waitFor(() =>
      expect(document.querySelector('[data-task-id="NORT-9.1"]')).not.toBeInTheDocument(),
    );
    expect(commandsSince(server, before)).toEqual(['DELETE /api/desk/task:NORT-9.1']);
  });

  it('dismisses a stopped agent alone in its worktree with a close, then takes it off the desk', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    server.change({ kind: 'agent', ids: ['a1f3c9e2'] }, (w) => {
      w.agents['a1f3c9e2'] = {
        ...w.agents['a1f3c9e2']!,
        state: 'exited',
        exitCode: 0,
        pendingRequestIds: [],
      };
    });
    // NORT-7.1, queued on the same branch, would hold the worktree open.
    await putAway(server, 'NORT-7.1');
    clickNode('NORT-7');
    const card = screen.getByRole('dialog', { name: 'Plan the order export' });

    await within(card).findByRole('button', { name: 'Resume' });
    expect(await dismissRuns(user, card)).toBe('and close alpha');
    const before = server.requests.length;
    await dismiss(user, card);
    await waitFor(() =>
      expect(document.querySelector('[data-task-id="NORT-7"]')).not.toBeInTheDocument(),
    );
    expect(commandsSince(server, before)).toEqual(['POST /api/desk/task:NORT-7/dismiss']);
    expect(dismissBodies(server, before)).toEqual([
      { chain: 'close', worktreeId: 'northwind-alpha' },
    ]);
  });

  it('asks before it trashes a worktree, then trashes and takes it off the desk', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    server.change({ kind: 'agent', ids: ['a1f3c9e2'] }, (w) => {
      w.agents['a1f3c9e2'] = {
        ...w.agents['a1f3c9e2']!,
        state: 'exited',
        exitCode: 0,
        pendingRequestIds: [],
      };
    });
    // NORT-7.1, queued on the same branch, would hold the worktree open.
    await putAway(server, 'NORT-7.1');
    clickNode('NORT-7');
    const card = screen.getByRole('dialog', { name: 'Plan the order export' });
    await within(card).findByRole('button', { name: 'Resume' });
    const before = server.requests.length;

    // Picking it asks, and sends nothing.
    await user.click(within(card).getByRole('button', { name: 'More actions' }));
    await user.click(within(card).getByRole('menuitem', { name: 'and trash the branch' }));
    const ask = within(card).getByRole('alertdialog', {
      name: 'Trash feat/orders? Its PR closes and the branch moves to trash/.',
    });
    await user.click(within(ask).getByRole('button', { name: 'Keep it' }));
    expect(commandsSince(server, before)).toEqual([]);

    // Keep it goes back to the items.
    await user.click(within(card).getByRole('menuitem', { name: 'and trash the branch' }));
    await user.click(within(card).getByRole('button', { name: 'Trash it' }));
    await waitFor(() =>
      expect(document.querySelector('[data-task-id="NORT-7"]')).not.toBeInTheDocument(),
    );
    expect(commandsSince(server, before)).toEqual(['POST /api/desk/task:NORT-7/dismiss']);
    expect(dismissBodies(server, before)).toEqual([
      { chain: 'trash', worktreeId: 'northwind-alpha' },
    ]);
  });

  it.each([
    [
      'and shelve the branch',
      'Shelve alpha? Work in progress is committed. Unmerged work gets a task to reopen it.',
      'Shelve it',
      'shelve',
    ],
    [
      'and ignore the branch',
      'Delete alpha? The checkout goes; the branch stays.',
      'Delete it',
      'delete',
    ],
  ])(
    'asks before %s, then runs it and takes the node off the desk',
    async (item, question, answer, chain) => {
      const user = userEvent.setup();
      const { server } = await renderApp();
      exitAgent(server, 'a1f3c9e2');
      await putAway(server, 'NORT-7.1');
      clickNode('NORT-7');
      const card = screen.getByRole('dialog', { name: 'Plan the order export' });
      await within(card).findByRole('button', { name: 'Resume' });
      const before = server.requests.length;

      await user.click(within(card).getByRole('button', { name: 'More actions' }));
      await user.click(within(card).getByRole('menuitem', { name: item }));
      const ask = within(card).getByRole('alertdialog', { name: question });
      expect(commandsSince(server, before)).toEqual([]);
      await user.click(within(ask).getByRole('button', { name: answer }));
      await waitFor(() =>
        expect(document.querySelector('[data-task-id="NORT-7"]')).not.toBeInTheDocument(),
      );
      expect(commandsSince(server, before)).toEqual(['POST /api/desk/task:NORT-7/dismiss']);
      expect(dismissBodies(server, before)).toEqual([{ chain, worktreeId: 'northwind-alpha' }]);
    },
  );

  it('ends the work of a queued task with no worktree with Dismiss on its row, and Cancel in its menu', async () => {
    const user = userEvent.setup();
    await renderApp();
    clickNode('NORT-15');
    const card = screen.getByRole('dialog', { name: 'Shape the reporting module' });

    expect(commands(card).getByRole('button', { name: 'Dismiss' })).toBeInTheDocument();
    await openMenu(user, card);
    expect(
      endTheWork(card)
        .getAllByRole('menuitem')
        .map((i) => i.textContent),
    ).toEqual(['Cancel the task']);
  });

  it('keeps the other ways to end the work on the row Dismiss of a queued task with a worktree', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    server.change({ kind: 'worktree', ids: ['northwind-golf'] }, (w) => {
      w.worktrees['northwind-golf'] = makeWorktree({
        id: 'northwind-golf',
        project: 'northwind',
        nato: 'golf',
        branch: 'feat/reporting',
      });
    });
    clickNode('NORT-15');
    const card = screen.getByRole('dialog', { name: 'Shape the reporting module' });
    await user.click(
      await commands(card).findByRole('button', { name: 'More ways to end the work' }),
    );
    expect(screen.getAllByRole('menuitem').length).toBeGreaterThan(1);
  });

  it('ends the work with Dismiss, or deletes the worktree, when the worktree is closed already', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    clickNode('f2c6a9d4');
    const card = screen.getByRole('dialog', { name: 'bravo · feat/task-index' });
    server.change({ kind: 'agent', ids: ['f2c6a9d4'] }, (w) => {
      w.agents['f2c6a9d4'] = { ...w.agents['f2c6a9d4']!, state: 'exited', exitCode: 0 };
    });
    server.change({ kind: 'worktree', ids: ['maelstrom-bravo'] }, (w) => {
      w.worktrees['maelstrom-bravo'] = { ...w.worktrees['maelstrom-bravo']!, isClosed: true };
    });

    await waitFor(() => expect(nodeState('f2c6a9d4')).not.toBe('working'));
    await openMenu(user, card);
    await waitFor(() => expect(menuLabels(card)).toEqual(['Dismiss', 'Delete']));
  });

  it('resumes a terminated agent from the card that terminated it, and terminate sends only a stop', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    clickNode('NORT-9');
    const card = screen.getByRole('dialog', { name: 'Migrate to Postgres 16' });

    await user.click(within(card).getByRole('button', { name: 'More actions' }));
    const before = server.requests.length;
    await user.click(within(card).getByRole('menuitem', { name: 'Terminate' }));
    await waitFor(() =>
      expect(within(card).getByRole('button', { name: 'Resume' })).toBeInTheDocument(),
    );
    expect(commandsSince(server, before)).toEqual(['POST /api/agents/d9a4c7f1/stop']);

    await user.click(within(card).getByRole('button', { name: 'Resume' }));
    await waitFor(() =>
      expect(within(card).queryByRole('button', { name: 'Resume' })).not.toBeInTheDocument(),
    );
    // Live again once the resume has ended, the control offers the live chains.
    await waitFor(() =>
      expect(commands(card).getByRole('button', { name: 'More actions' })).toBeEnabled(),
    );
    await openMenu(user, card);
    // NORT-9.1 still uses bravo, so the close is held and Dismiss takes off desk.
    expect(menuLabels(card)).toEqual([
      'Terminate',
      'Dismiss',
      'and close bravo',
      'and shelve the branch',
      'and trash the branch',
      'and ignore the branch',
    ]);
    expect(endTheWork(card).getByRole('menuitem', { name: 'Dismiss' })).toHaveAccessibleDescription(
      'and take off desk',
    );
  });

  it('resumes and compacts from the Resume menu, and the main segment resumes alone', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    exitAgent(server, 'd9a4c7f1');
    clickNode('NORT-9');
    const card = screen.getByRole('dialog', { name: 'Migrate to Postgres 16' });
    const resumeBodies = (from: number) =>
      server.requests
        .slice(from)
        .filter((r) => r.method === 'POST' && r.path.endsWith('/resume'))
        .map((r) => r.body);

    let before = server.requests.length;
    await user.click(await within(card).findByRole('button', { name: 'More resume actions' }));
    await user.click(within(card).getByRole('menuitem', { name: 'Resume and compact' }));
    await waitFor(() => expect(resumeBodies(before)).toEqual([{ compact: true }]));
    await waitFor(() =>
      expect(within(card).queryByRole('button', { name: 'Resume' })).not.toBeInTheDocument(),
    );

    exitAgent(server, 'd9a4c7f1');
    before = server.requests.length;
    await user.click(await within(card).findByRole('button', { name: 'Resume' }));
    await waitFor(() => expect(resumeBodies(before)).toEqual([{}]));
  });

  it("starts a New session from the Resume menu of a task's exited agent", async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    clickNode('NORT-9');
    const card = screen.getByRole('dialog', { name: 'Migrate to Postgres 16' });
    // A live agent offers no Resume menu, so no New session either.
    expect(within(card).queryByRole('button', { name: 'More resume actions' })).toBeNull();

    exitAgent(server, 'd9a4c7f1');
    await user.click(await within(card).findByRole('button', { name: 'More resume actions' }));
    // The main segment stays Resume: New session is a menu choice.
    expect(within(card).getByRole('button', { name: 'Resume' })).toBeInTheDocument();
    const before = server.requests.length;
    await user.click(within(card).getByRole('menuitem', { name: /^New session/ }));
    await waitFor(() =>
      expect(
        server.requests
          .slice(before)
          .filter((r) => r.method === 'POST' && r.path.endsWith('/launch'))
          .map((r) => r.body),
      ).toEqual([{ newSession: true }]),
    );
  });

  it('shows on the card why the host refused a Resume', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    exitAgent(server, 'd9a4c7f1');
    server.world.operationFaults[faultKey('resume', 'd9a4c7f1')] = {
      step: 'resume_agent',
      words: 'agent d9a4c7f1 is running',
    };
    clickNode('NORT-9');
    const card = screen.getByRole('dialog', { name: 'Migrate to Postgres 16' });

    await user.click(await within(card).findByRole('button', { name: 'Resume' }));
    // The open card holds the refusal it marks seen; the button says nothing.
    await waitFor(() => expect(card).toHaveTextContent('agent d9a4c7f1 is running'));
    expect(within(card).queryByRole('alert')).toBeNull();
  });

  it('dismisses a live agent alone in its worktree with a close, then takes it off the desk', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    clickNode('NORT-12');
    const card = screen.getByRole('dialog', { name: 'Rotate auth tokens' });

    expect(await dismissRuns(user, card)).toBe('and close delta');
    const before = server.requests.length;
    await dismiss(user, card);
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Rotate auth tokens' })).toBeNull(),
    );
    await waitFor(() =>
      expect(document.querySelector('[data-task-id="NORT-12"]')).not.toBeInTheDocument(),
    );
    // The close stops the agent itself, so the chain sends no stop.
    expect(commandsSince(server, before)).toEqual(['POST /api/desk/task:NORT-12/dismiss']);
    expect(dismissBodies(server, before)).toEqual([
      { chain: 'close', worktreeId: 'northwind-delta' },
    ]);
  });

  it('closes the card as a Dismiss starts, and leaves the node with its refusal', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    await putAway(server, 'NORT-9.1');
    clickNode('NORT-9');
    const card = screen.getByRole('dialog', { name: 'Migrate to Postgres 16' });

    // The subagent d9a4c7f1.1 is live in the same worktree, and does not hold the close.
    expect(await dismissRuns(user, card)).toBe('and close bravo');
    const before = server.requests.length;
    await dismiss(user, card);
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Migrate to Postgres 16' })).toBeNull(),
    );
    await waitFor(() =>
      expect(nodeEl('NORT-9')).toHaveTextContent('Worktree has uncommitted changes'),
    );
    // No card read the refusal, so it waits Unseen in the strip.
    expect(commandsSince(server, before)).toEqual(['POST /api/desk/task:NORT-9/dismiss']);
    expect(
      screen
        .getByRole('region', { name: 'Operations now' })
        .querySelector('[data-operation-id="op1"]'),
    ).toHaveAttribute('data-state', 'refused');

    // The chains that skip the refusal are Dismisses too: they end off the desk.
    clickNode('NORT-9');
    const again = screen.getByRole('dialog', { name: 'Migrate to Postgres 16' });
    const next = within(again).getByRole('group', { name: 'Next' });
    const after = server.requests.length;
    await user.click(within(next).getByRole('button', { name: 'Shelve' }));
    await user.click(within(again).getByRole('button', { name: 'Shelve it' }));
    await waitFor(() =>
      expect(document.querySelector('[data-task-id="NORT-9"]')).not.toBeInTheDocument(),
    );
    expect(dismissBodies(server, after)).toEqual([
      { chain: 'shelve', worktreeId: 'northwind-bravo' },
    ]);
  });

  it('leaves the node on the desk when the stop of a Dismiss fails', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    server.world.operationFaults[faultKey('dismiss', 'NORT-9')] = {
      step: 'stop_agent',
      words: 'no such agent',
    };
    clickNode('NORT-9');
    const card = screen.getByRole('dialog', { name: 'Migrate to Postgres 16' });

    // NORT-9.1 holds the close, so Dismiss stops the agent and takes it off the desk.
    expect(await dismissRuns(user, card)).toBe('and take off desk');
    await dismiss(user, card);
    await waitFor(() => expect(nodeEl('NORT-9')).toHaveTextContent('no such agent'));
  });

  it('terminates a live node with no desk entry, and has nothing to take off the desk', async () => {
    const user = userEvent.setup();
    const { server, queryClient } = await renderApp();
    // The task list row removes a live task from the desk; its node draws on.
    server.change({ kind: 'desk', ids: ['task:NORT-9'] }, (w) => {
      delete w.desk['task:NORT-9'];
    });
    await waitFor(() =>
      expect(queryClient.getQueryData<DeskBody>(keys.desk())?.desk.map((e) => e.id)).not.toContain(
        'task:NORT-9',
      ),
    );
    clickNode('NORT-9');
    const card = screen.getByRole('dialog', { name: 'Migrate to Postgres 16' });

    expect(await dismissRuns(user, card)).toBe('and take off desk');
    const before = server.requests.length;
    server.stepMs = 300;
    await dismiss(user, card);
    // Stopped, with no entry, it still draws: the Dismiss is not over.
    await waitFor(() => expect(server.world.agents['d9a4c7f1']!.state).toBe('exited'));
    await waitFor(() =>
      expect(document.querySelector('[data-task-id="NORT-9"]')).toHaveAttribute(
        'data-state',
        'stopped',
      ),
    );
    expect(document.querySelector('[data-task-id="NORT-9"] [data-operation]')).toHaveAttribute(
      'data-operation',
      'running',
    );
    await waitFor(
      () => expect(document.querySelector('[data-task-id="NORT-9"]')).not.toBeInTheDocument(),
      { timeout: 2000 },
    );
    expect(commandsSince(server, before)).toEqual(['POST /api/desk/task:NORT-9/dismiss']);
  });

  it('holds the close while another agent still runs in the worktree', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    await putAway(server, 'MAEL-40.2');
    clickNode('f2c6a9d4');
    const card = screen.getByRole('dialog', { name: 'bravo · feat/task-index' });

    await user.click(within(card).getByRole('button', { name: 'More actions' }));
    const close = within(card).getByRole('menuitem', {
      name: 'and close bravo',
    });
    expect(close).toHaveAttribute('aria-disabled', 'true');
    expect(close).toHaveAccessibleDescription('1 other agent still running in bravo');
  });

  it('names each kind of holder when an agent and a task both hold the close', async () => {
    const user = userEvent.setup();
    await renderApp();
    clickNode('f2c6a9d4');
    const card = screen.getByRole('dialog', { name: 'bravo · feat/task-index' });

    await user.click(within(card).getByRole('button', { name: 'More actions' }));
    const close = within(card).getByRole('menuitem', {
      name: 'and close bravo',
    });
    expect(close).toHaveAttribute('aria-disabled', 'true');
    expect(close).toHaveAccessibleDescription(
      // The live agent runs MAEL-40.1; MAEL-40.2 waits on the same branch.
      '1 other agent and 1 other task still use bravo',
    );
  });

  it('holds the close while a queued task still uses the worktree, and Dismiss takes off desk', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    // NORT-7 has no live agent; NORT-7.1 waits on the same branch.
    exitAgent(server, 'a1f3c9e2');
    clickNode('NORT-7');
    const card = screen.getByRole('dialog', { name: 'Plan the order export' });
    await within(card).findByRole('button', { name: 'Resume' });

    await user.click(commands(card).getByRole('button', { name: 'More actions' }));
    const close = within(card).getByRole('menuitem', { name: 'and close alpha' });
    expect(close).toHaveAttribute('aria-disabled', 'true');
    expect(close).toHaveAccessibleDescription('1 other task still uses alpha');
    await user.keyboard('{Escape}');

    expect(await dismissRuns(user, card)).toBe('Off desk');
    const before = server.requests.length;
    await dismiss(user, card);
    await waitFor(() => expect(nodeEl('NORT-7')).not.toBeInTheDocument());
    expect(commandsSince(server, before)).toEqual(['DELETE /api/desk/task:NORT-7']);
  });

  it('reads the PR number in the facts of a card node', async () => {
    await renderApp();
    const facts = () =>
      document.querySelector('[data-task-id="NORT-12"] [data-testid="node-facts"]');
    expect(
      within(facts() as HTMLElement).getByRole('link', { name: 'PR #118, CI running' }),
    ).toBeInTheDocument();
    // A task on a worktree with no PR says nothing.
    expect(
      document.querySelector('[data-task-id="NORT-9"] [aria-label^="PR #"]'),
    ).not.toBeInTheDocument();
  });

  it('draws no PR its task did not register, though its branch has one', async () => {
    const { server } = await renderApp();
    act(() => {
      server.change({ kind: 'task', ids: ['NORT-12'] }, (w) => {
        w.tasks['NORT-12'] = { ...w.tasks['NORT-12']!, prs: [] };
      });
    });
    await waitFor(() => {
      const node = document.querySelector('[data-task-id="NORT-12"]') as HTMLElement;
      expect(within(node).queryByLabelText(/^PR #118/)).toBeNull();
      expect(node).toBeInTheDocument();
    });
  });

  it('names the clean-up of a quiet graph node in words beside its icon', async () => {
    await renderApp({ scenario: 'every-state' });
    const title = await screen.findByTitle('Built, with a conflict');
    expect(title).toHaveTextContent(/^Conflict/);
  });

  it('draws a free agent once, named by the worktree it runs in', async () => {
    await renderApp();
    const node = document.querySelector('[data-task-id="f2c6a9d4"]');
    expect(node).toBeInTheDocument();
    expect(node).toHaveTextContent('bravo · feat/task-index');
    // The agent is not linked to a task, so no task node stands for it too.
    expect(document.querySelectorAll('[data-task-id="f2c6a9d4"]')).toHaveLength(1);
  });
});

describe('the node action', () => {
  /** The quiet action of the collapsed node of `taskId`, if it has one. */
  const action = (taskId: string) =>
    nodeEl(taskId)!.querySelector<HTMLElement>('[data-testid="node-action"]');

  it('shows the first tool of a waiting node below its title, and opens its tab without expanding the node', async () => {
    const user = userEvent.setup();
    await renderApp();
    const review = action('NORT-7')!;
    expect(review).toHaveTextContent('Review the plan');
    await user.click(within(review).getByRole('link', { name: 'Review the plan' }));
    await waitFor(() => expect(openTab('document:doc-nort7-plan')).toBeInTheDocument());
    expect(screen.queryByRole('dialog', { name: 'Plan the order export' })).not.toBeInTheDocument();
  });

  it('shows no action on a working node or a queued node', async () => {
    await renderApp();
    expect(nodeState('NORT-9')).toBe('working');
    expect(action('NORT-9')).toBeNull();
    expect(nodeState('NORT-15')).toBe('queued');
    expect(action('NORT-15')).toBeNull();
  });

  it('puts the action of the first attention node alone in Seal text', async () => {
    await renderApp();
    // The plan review ranks before the document review and the question.
    expect(action('NORT-7')).toHaveAttribute('data-primary');
    expect(action('NORT-12')).not.toHaveAttribute('data-primary');
    expect(action('MAEL-52')).not.toHaveAttribute('data-primary');
  });

  it('asks before the Merge of a built node, and merges after the answer', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp({ scenario: 'every-state' });
    // NORT-28 is built, and its PR is ready.
    await user.click(within(action('NORT-28')!).getByRole('button', { name: 'Merge' }));
    const posts = () =>
      server.requests.filter((r) => r.method === 'POST' && /merge/.test(r.path)).map((r) => r.path);
    expect(posts()).toEqual([]);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    const ask = within(action('NORT-28')!).getByRole('alertdialog');
    await user.click(within(ask).getByRole('button', { name: 'Merge' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
  });

  it('takes a done node off the desk from its Dismiss', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    server.change({ kind: 'task', ids: ['NORT-9.1'] }, (w) => {
      w.tasks['NORT-9.1'] = { ...w.tasks['NORT-9.1']!, status: 'merged', done: true };
    });
    const dismiss = await waitFor(() => within(action('NORT-9.1')!).getByRole('button'));
    expect(dismiss).toHaveTextContent('Dismiss');
    const before = server.requests.length;
    await user.click(dismiss);
    await waitFor(() => expect(nodeEl('NORT-9.1')).not.toBeInTheDocument());
    expect(commandsSince(server, before)).toEqual(['DELETE /api/desk/task:NORT-9.1']);
  });
  it('launches a ready node from its Start', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    const start = within(action('NORT-20')!).getByRole('button');
    expect(start).toHaveTextContent('Start');
    const before = server.requests.length;
    await user.click(start);
    await waitFor(() =>
      expect(commandsSince(server, before)).toEqual(['POST /api/tasks/NORT-20/launch']),
    );
  });

  it('resumes the agent that exited by itself from its Resume', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp({ scenario: 'every-state' });
    // NORT-31's agent exited by itself.
    const resume = within(action('NORT-31')!).getByRole('button');
    expect(resume).toHaveTextContent('Resume');
    const before = server.requests.length;
    await user.click(resume);
    await waitFor(() =>
      expect(commandsSince(server, before)).toEqual(['POST /api/agents/agent-11/resume']),
    );
  });
});

describe('change notices', () => {
  it('a notice moves a working node into needs-attention with no reload', async () => {
    const { server } = await renderApp();
    expect(nodeState('NORT-9')).toBe('working');
    askQuestion(server);
    await waitFor(() => expect(nodeState('NORT-9')).toBe('needs-attention'));
    expect(chipCount()).toBe(4);
  });

  it('marks the lane label of a project with a Project warning', async () => {
    const { server } = await renderApp();
    const group = (id: string) =>
      document.querySelector<HTMLElement>(`[data-testid="lane"][data-lane="${id}"]`)!;
    expect(within(group('northwind')).queryByTestId('project-warning')).not.toBeInTheDocument();
    server.change({ kind: 'project', ids: ['northwind'] }, (w) => {
      w.projects.northwind!.warnings = [
        'main is 3 commits behind origin/main — run `mael project check northwind`',
      ];
    });
    const mark = await within(group('northwind')).findByRole('img', {
      name: 'main is 3 commits behind origin/main — run `mael project check northwind`',
    });
    expect(mark).toHaveAttribute(
      'title',
      'main is 3 commits behind origin/main — run `mael project check northwind`',
    );
  });

  it('a notice for a task the world no longer holds takes its node away', async () => {
    const { server } = await renderApp();
    expect(document.querySelector('[data-task-id="NORT-9.1"]')).toBeInTheDocument();
    server.change({ kind: 'task', ids: ['NORT-9.1'] }, (w) => {
      delete w.tasks['NORT-9.1'];
    });
    await waitFor(() =>
      expect(document.querySelector('[data-task-id="NORT-9.1"]')).not.toBeInTheDocument(),
    );
  });
});

describe('grouping and filters', () => {
  /** The project of each Desk lane, in order. */
  const laneIds = () => screen.getAllByTestId('lane').map((lane) => lane.getAttribute('data-lane'));
  /** The words of each filter chip, in order. */
  const chips = () => screen.queryAllByTestId('filter-chip').map((chip) => chip.textContent);
  const deskIds = () =>
    screen.getAllByTestId('task-node').map((node) => node.getAttribute('data-task-id'));

  it('puts a filter in the URL, and Back takes it off again', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp();
    const filter = await openFilter(user);
    await toggleProjects(user, filter, 'northwind');
    await user.selectOptions(filter.getByLabelText('Agent state'), 'idle');
    expect(router.state.location.search).toBe('?project=northwind&agents=idle');
    await act(() => router.navigate(-1));
    expect(filter.getByLabelText('Agent state')).toHaveValue('all');
    expect(projectPick(filter)).toBe('northwind');
  });

  it('opens on the filters the URL names, each as a chip', async () => {
    const user = userEvent.setup();
    await renderApp({ url: '/desk?project=maelstrom&branch=maelstrom/feat/orchestrator-ui' });
    expect(chips()).toEqual(['Project: maelstrom', 'Branch: feat/orchestrator-ui']);
    const filter = await openFilter(user);
    expect(projectPick(filter)).toBe('maelstrom');
    expect(filter.getByLabelText('Branch')).toHaveValue('maelstrom/feat/orchestrator-ui');
  });

  it('draws a chip for each chosen filter, and its remove control takes the filter off', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp();
    expect(chips()).toEqual([]);
    const filter = await openFilter(user);
    await toggleProjects(user, filter, 'northwind');
    await user.selectOptions(filter.getByLabelText('Agent state'), 'idle');
    await user.keyboard('{Escape}');
    expect(chips()).toEqual(['Project: northwind', 'Agent state: Idle']);

    await user.click(screen.getByRole('button', { name: 'Remove the Project filter' }));
    expect(router.state.location.search).toBe('?agents=idle');
    expect(chips()).toEqual(['Agent state: Idle']);
  });

  it.each([
    ['the desk', 'wide', '/desk?project=northwind&agents=idle&q=orders'],
    ['the desk', 'narrow', '/desk?project=northwind&agents=idle&q=orders'],
    ['Tasks, back to Open', 'wide', '/tasks?project=northwind&status=merged'],
    ['Tasks, back to Open', 'narrow', '/tasks?project=northwind&status=merged'],
  ] as const)(
    'shows Clear filters while a filter or a search is set on %s (%s), and a click clears them all',
    async (_view, viewport, url) => {
      const user = userEvent.setup();
      const { router } = await renderApp({ viewport, url });
      // The narrow layout holds its filters in the Filters side sheet.
      if (viewport === 'narrow') await user.click(screen.getByRole('button', { name: /^Filter/ }));
      await user.click(await screen.findByRole('button', { name: 'Clear filters' }));
      expect(router.state.location.search).toBe('');
      expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull();
    },
  );

  it('a click on a lane head filters the Desk to its project, and a second click takes the filter off', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp();
    const head = (name: string) => screen.getByRole('button', { name, pressed: false });
    fireEvent.click(nodeEl('NORT-9.1')!, { shiftKey: true });

    await user.click(head('northwind'));
    expect(router.state.location.search).toBe('?project=northwind');
    expect(chips()).toEqual(['Project: northwind']);
    // The click is not also a click on the plane: the selection stays.
    expect(document.querySelector('[data-task-id="NORT-9.1"][data-selected]')).not.toBeNull();

    await user.click(screen.getByRole('button', { name: 'northwind', pressed: true }));
    expect(router.state.location.search).toBe('');
    expect(chips()).toEqual([]);
  });

  it('presses no lane head for a pick of several, and a click on one picks that project alone', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp({ url: '/desk?project=maelstrom,northwind' });
    for (const name of ['maelstrom', 'northwind'])
      expect(screen.getByRole('button', { name })).toHaveAttribute('aria-pressed', 'false');
    await user.click(screen.getByRole('button', { name: 'northwind', pressed: false }));
    expect(router.state.location.search).toBe('?project=northwind');
  });

  it('ticks two projects in one open of the popout: both lanes, one chip, a comma list', async () => {
    const user = userEvent.setup();
    const { server, router } = await renderApp();
    server.change({ kind: 'task', ids: ['RIVER-1'] }, (w) => {
      w.tasks['RIVER-1'] = makeTask({ id: 'RIVER-1', project: 'riverbend' });
    });
    server.change({ kind: 'desk', ids: ['task:RIVER-1'] }, (w) => {
      w.desk['task:RIVER-1'] = { id: 'task:RIVER-1', addedAt: '2026-01-01T00:00:00Z' };
    });
    await waitFor(() => expect(laneIds()).toContain('riverbend'));
    const filter = await openFilter(user);
    await toggleProjects(user, filter, 'northwind', 'maelstrom');
    // The menu closed, and the popout around it stays open.
    expect(screen.getByRole('dialog', { name: 'Filter' })).toBeVisible();
    expect(projectPick(filter)).toBe('maelstrom, northwind');
    expect(router.state.location.search).toBe('?project=maelstrom,northwind');
    expect(chips()).toEqual(['Project: maelstrom, northwind']);
    expect(laneIds()).toEqual(['maelstrom', 'northwind']);
  });

  it('a click on a lane head clears the Branch filter', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp({ url: '/desk?branch=maelstrom/feat/orchestrator-ui' });
    await user.click(screen.getByRole('button', { name: 'maelstrom' }));
    expect(router.state.location.search).toBe('?project=maelstrom');
  });

  it('draws the lane head of a free agent with no project, but not as a filter button', async () => {
    const { server } = await renderApp();
    server.change({ kind: 'agent', ids: ['free1'] }, (w) => {
      w.agents['free1'] = makeAgent({ id: 'free1', taskId: '', project: '', worktreeId: '' });
    });
    expect(await screen.findByText('No project')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'No project' })).toBeNull();
  });

  it('uses one Project and Branch filter in Desk and Tasks', async () => {
    const user = userEvent.setup();
    await renderApp();

    let filter = await openFilter(user);
    await toggleProjects(user, filter, 'northwind');
    await user.selectOptions(filter.getByLabelText('Branch'), 'northwind/feat/orders');
    await user.click(paneItem('Tasks'));

    filter = await openFilter(user);
    expect(projectPick(filter)).toBe('northwind');
    expect(filter.getByLabelText('Branch')).toHaveValue('northwind/feat/orders');
    expect(
      within(screen.getByTestId('task-list'))
        .getAllByRole('row')
        .map((row) => row.textContent),
    ).toEqual(expect.arrayContaining([expect.stringContaining('NORT-7')]));
    expect(isShowing('Tasks')).toBe(true);

    await user.click(paneItem('Desk'));
    filter = await openFilter(user);
    expect(projectPick(filter)).toBe('northwind');
    expect(filter.getByLabelText('Branch')).toHaveValue('northwind/feat/orders');
  });

  it('keeps a branch picked on Tasks on the Desk, and otherwise offers only the desk work', async () => {
    const user = userEvent.setup();
    await renderApp();
    const values = (filter: ReturnType<typeof within>, label: string) =>
      [...(filter.getByLabelText(label) as HTMLSelectElement).options].map((o) => o.value);

    // spike/graphql has no desk work, so only Tasks offers it.
    await user.click(paneItem('Tasks'));
    let filter = await openFilter(user);
    await user.selectOptions(filter.getByLabelText('Branch'), 'northwind/spike/graphql');
    await user.click(paneItem('Desk'));
    filter = await openFilter(user);
    expect(filter.getByLabelText('Branch')).toHaveValue('northwind/spike/graphql');

    // The branch stays while its project is picked or none is, and goes when another is picked.
    await toggleProjects(user, filter, 'northwind');
    expect(filter.getByLabelText('Branch')).toHaveValue('northwind/spike/graphql');
    await toggleProjects(user, filter, 'northwind');
    expect(filter.getByLabelText('Branch')).toHaveValue('northwind/spike/graphql');
    await toggleProjects(user, filter, 'maelstrom');
    expect(filter.getByLabelText('Branch')).toHaveValue('');
    await toggleProjects(user, filter, 'maelstrom');
    // riverbend has no work at all.
    expect(await offeredProjects(user, filter)).toEqual(['maelstrom', 'northwind']);
    expect(values(filter, 'Branch')).toEqual([
      '',
      'maelstrom/feat/orchestrator-ui',
      'maelstrom/feat/task-index',
      'northwind/feat/db-migrate',
      'northwind/feat/order-search',
      'northwind/feat/orders',
      'northwind/feat/reporting',
      'northwind/feat/rotate-auth-tokens-for-every-service',
    ]);
  });

  it('filters Desk nodes by agent state', async () => {
    const user = userEvent.setup();
    await renderApp();

    const filter = await openFilter(user);
    await user.selectOptions(filter.getByLabelText('Agent state'), 'planned');

    expect(deskIds()).toEqual(expect.arrayContaining(['NORT-15']));
    expect(document.querySelector('[data-task-id="NORT-9"]')).not.toBeInTheDocument();
  });

  it('opens the search field from its button, and a field with text stays open', async () => {
    const user = userEvent.setup();
    await renderApp();
    expect(screen.queryByLabelText('Search')).not.toBeInTheDocument();

    // An empty field closes when the focus leaves it.
    await user.click(screen.getByRole('button', { name: 'Open the search' }));
    expect(screen.getByLabelText('Search')).toHaveFocus();
    await user.click(screen.getByTestId('desk-tools'));
    expect(screen.queryByLabelText('Search')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Open the search' }));
    await user.type(screen.getByLabelText('Search'), 'order');
    await user.click(screen.getByTestId('desk-tools'));
    expect(screen.getByLabelText('Search')).toHaveValue('order');
  });

  it('one Search filters the Desk nodes and the Tasks rows', async () => {
    const user = userEvent.setup();
    await renderApp();

    await user.click(screen.getByRole('button', { name: 'Open the search' }));
    await user.type(screen.getByLabelText('Search'), 'ORDER EXPORT');
    await waitFor(() => expect(deskIds().sort()).toEqual(['NORT-7', 'NORT-7.1']));

    await user.click(paneItem('Tasks'));
    expect(screen.getByLabelText('Search the tasks')).toHaveValue('ORDER EXPORT');
    const rowIds = [...screen.getByTestId('task-list').querySelectorAll('[data-task-id]')].map(
      (row) => row.getAttribute('data-task-id'),
    );
    expect(rowIds.sort()).toEqual(['NORT-7', 'NORT-7.1']);
  });

  it('shows the Search a Back returns to', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp();
    const search = () => screen.getByLabelText('Search');
    await user.click(screen.getByRole('button', { name: 'Open the search' }));
    await user.type(search(), 'order');
    await waitFor(() => expect(router.state.location.search).toBe('?q=order'));
    const filter = await openFilter(user);
    await toggleProjects(user, filter, 'northwind');
    await user.clear(search());
    await waitFor(() => expect(router.state.location.search).toBe('?project=northwind'));
    await act(() => router.navigate(-1));
    expect(search()).toHaveValue('order');
  });

  it('shows the Search a Back returns to before the cleared Search has rendered', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp();
    const search = () => screen.getByLabelText('Search');
    await user.click(screen.getByRole('button', { name: 'Open the search' }));
    await user.type(search(), 'order');
    await waitFor(() => expect(router.state.location.search).toBe('?q=order'));
    const filter = await openFilter(user);
    await toggleProjects(user, filter, 'northwind');
    await user.clear(search());
    // One act: the clear commits, and Back runs, with no render between. A loaded
    // machine does this; the field must still not take the '' it never rendered.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(router.state.location.search).toBe('?project=northwind');
      await router.navigate(-1);
    });
    expect(search()).toHaveValue('order');
  });

  it('filtering by branch removes the nodes of other branches', async () => {
    const user = userEvent.setup();
    await renderApp();
    const filter = await openFilter(user);
    await user.selectOptions(filter.getByLabelText('Branch'), 'northwind/feat/orders');
    expect(deskIds().sort()).toEqual(['NORT-7', 'NORT-7.1']);
  });

  it('heads each progress zone with its name and the count of its nodes', async () => {
    await renderApp();
    const heads = [...document.querySelectorAll<HTMLElement>('[data-testid="zone-label"]')];
    const zones = heads.map((el) => el.parentElement!.dataset.zone!);
    expect(zones).toEqual(['queued', 'todo', 'running', 'built', 'done']);
    for (const [i, head] of heads.entries()) {
      const nodes = document.querySelectorAll(
        `[data-testid="task-node"][data-zone="${zones[i]}"]`,
      ).length;
      expect(within(head).getByTestId('zone-count')).toHaveTextContent(String(nodes));
    }
    expect(heads.map((el) => el.firstChild?.textContent)).toEqual([
      'Queued',
      'Next',
      'Running',
      'Built',
      'Done',
    ]);
  });

  // The canvas has one grouping: project lanes with worktree boxes.
  it('draws a lane per project', async () => {
    await renderApp();
    const lanes = [...document.querySelectorAll('[data-testid="lane"]')];
    expect(lanes.map((l) => l.getAttribute('data-lane'))).toEqual(['maelstrom', 'northwind']);
  });

  it('a project lane boxes each worktree that holds a node, and puts an empty one in Can close', async () => {
    const { server } = await renderApp();
    // Every box on the board, so one that should not draw cannot hide. A
    // worktree whose nodes sit in two zones draws a box in each.
    const boxes = (empty: boolean) => [
      ...new Set(
        [...document.querySelectorAll('[data-testid="worktree-box"]')]
          .filter((box) => box.getAttribute('data-empty') === String(empty))
          .map((box) => box.getAttribute('data-worktree-id')),
      ),
    ];
    // `_main` holds no node, so it has no box. Every open worktree holds a
    // node, so nothing can close.
    expect(boxes(false).sort()).toEqual([
      'maelstrom-alpha',
      'maelstrom-bravo',
      'northwind-alpha',
      'northwind-bravo',
      'northwind-delta',
    ]);
    expect(boxes(true)).toEqual([]);

    // Opening a worktree that holds nothing adds it to its lane's Can close row.
    server.change({ kind: 'worktree', ids: ['northwind-charlie'] }, (w) => {
      w.worktrees['northwind-charlie']!.isClosed = false;
    });
    await waitFor(() => expect(boxes(true)).toEqual(['northwind-charlie']));
    expect(screen.getByRole('group', { name: 'Can close, northwind' })).toContainElement(
      document.querySelector('[data-worktree-id="northwind-charlie"]'),
    );
  });
});

describe('selection', () => {
  const bar = () => screen.queryByRole('region', { name: 'Bulk actions' });
  const shiftClick = (taskId: string) => fireEvent.click(nodeEl(taskId)!, { shiftKey: true });
  const selected = () =>
    [...document.querySelectorAll('[data-task-id][data-selected]')].map((n) =>
      n.getAttribute('data-task-id'),
    );

  it('Shift-click toggles nodes in the selection, and a plain click clears it and expands', async () => {
    await renderApp();
    shiftClick('NORT-9.1');
    expect(selected()).toEqual(['NORT-9.1']);
    // One node is not a bulk action.
    expect(bar()).not.toBeInTheDocument();
    shiftClick('f2c6a9d4');
    expect(within(bar()!).getByText('2 selected')).toBeInTheDocument();
    shiftClick('NORT-9.1');
    expect(selected()).toEqual(['f2c6a9d4']);

    shiftClick('NORT-9.1');
    clickNode('NORT-7');
    expect(selected()).toEqual([]);
    expect(bar()).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Plan the order export' })).toBeInTheDocument();
  });

  it('counts two Shift-clicks that land before a render', async () => {
    await renderApp();
    act(() => {
      shiftClick('NORT-9.1');
      shiftClick('f2c6a9d4');
    });
    expect(selected().sort()).toEqual(['NORT-9.1', 'f2c6a9d4']);
  });

  it('leaves an opening node out, and keeps the Selection on a Shift-click that misses', async () => {
    const { server } = await renderApp();
    server.change({ kind: 'operation', ids: ['op9'] }, (w) => {
      w.operations['op9'] = {
        id: 'op9',
        kind: 'start',
        project: 'northwind',
        worktreeId: null,
        taskId: null,
        agentId: null,
        words: 'Starting an agent',
        state: 'running',
        startedAt: '2026-10-12T10:00:00Z',
        endedAt: null,
        seen: false,
        steps: [],
      };
    });
    await waitFor(() => expect(nodeEl('op:op9')).toBeInTheDocument());
    shiftClick('NORT-9.1');
    fireEvent.click(nodeEl('op:op9')!, { shiftKey: true });
    fireEvent.click(document.querySelector('[data-testid="worktree-box"]')!, { shiftKey: true });
    expect(selected()).toEqual(['NORT-9.1']);
  });

  it("Shift-click on the open card's own node selects it once", async () => {
    await renderApp();
    clickNode('NORT-7');
    shiftClick('NORT-7');
    expect(selected()).toEqual(['NORT-7']);
  });

  it('Shift-click with a card open selects the expanded node too, and collapses the card', async () => {
    await renderApp();
    clickNode('NORT-7');
    shiftClick('NORT-9.1');
    expect(selected().sort()).toEqual(['NORT-7', 'NORT-9.1']);
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: 'Plan the order export' }),
      ).not.toBeInTheDocument(),
    );
  });

  it('Esc, a click on the plane and Clear each clear the selection', async () => {
    const user = userEvent.setup();
    await renderApp();
    const selectTwo = () => {
      shiftClick('NORT-9.1');
      shiftClick('f2c6a9d4');
      expect(selected()).toHaveLength(2);
    };

    selectTwo();
    // Esc in the open Comm offer closes the offer alone.
    await user.click(within(bar()!).getByRole('combobox', { name: 'Comm' }));
    await user.keyboard('{Escape}');
    expect(selected()).toHaveLength(2);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(selected()).toEqual([]);

    selectTwo();
    fireEvent.click(screen.getByTestId('canvas-view'));
    expect(selected()).toEqual([]);

    selectTwo();
    await user.click(within(bar()!).getByRole('button', { name: 'Clear' }));
    expect(selected()).toEqual([]);
  });

  /** The body of each PATCH the server was sent since `from`, by task. */
  const patches = (server: FakeServer, from: number) =>
    server.requests
      .slice(from)
      .filter((r) => r.method === 'PATCH')
      .map((r) => [r.path, r.body]);

  it('sets the status of the selected tasks, and skips a free agent', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    shiftClick('NORT-9.1');
    shiftClick('f2c6a9d4');
    const before = server.requests.length;

    await user.selectOptions(
      within(bar()!).getByRole('combobox', { name: 'Set status' }),
      'cancelled',
    );

    await waitFor(() => expect(selected()).toEqual([]));
    expect(commandsSince(server, before)).toEqual(['POST /api/tasks/NORT-9.1/status']);
  });

  it('links a comm to the selected tasks not yet linked, then unlinks it from each', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp({ scenario: 'comms' });
    // NORT-12 feeds c2 already.
    shiftClick('NORT-12');
    shiftClick('NORT-9.1');
    let before = server.requests.length;

    await user.type(within(bar()!).getByRole('combobox', { name: 'Comm' }), 'c2');
    const link = within(bar()!).getByRole('button', { name: 'Link' });
    await waitFor(() => expect(link).toBeEnabled());
    await user.click(link);

    await waitFor(() => expect(selected()).toEqual([]));
    expect(patches(server, before)).toEqual([['/api/tasks/NORT-9.1', { comms: ['c2'] }]]);
    // The change notice brings the linked task's row.
    await waitFor(() => expect(nodeEl('NORT-9.1')).toHaveTextContent('Night Owl'));

    shiftClick('NORT-12');
    shiftClick('NORT-9.1');
    await waitFor(() =>
      expect(
        within(bar()!).getByRole('option', { name: 'Refunds retry on their own' }),
      ).toBeInTheDocument(),
    );
    before = server.requests.length;
    await user.selectOptions(within(bar()!).getByRole('combobox', { name: 'Unlink comm' }), 'c2');
    await user.click(within(bar()!).getByRole('button', { name: 'Unlink' }));

    await waitFor(() => expect(selected()).toEqual([]));
    expect(patches(server, before)).toEqual([
      ['/api/tasks/NORT-12', { comms: [] }],
      ['/api/tasks/NORT-9.1', { comms: [] }],
    ]);
  });

  it("asks before a Dismiss that ends a live agent, closes a shared worktree once, and closes the nodes' tabs as it starts", async () => {
    const user = userEvent.setup();
    // NORT-7 waits on a review, so its card has no Changes link: the URL opens the tab.
    const { server } = await renderApp({ url: '/desk?panel=changes/northwind-alpha' });
    await openSession(user, 'NORT-7');
    await user.keyboard('{Escape}');
    expect(openTab('session:a1f3c9e2')).not.toBeNull();
    expect(openTab('changes:northwind-alpha')).not.toBeNull();
    // NORT-7 runs in northwind-alpha; NORT-7.1 is on its branch, so in alpha too.
    shiftClick('NORT-7');
    shiftClick('NORT-7.1');
    const before = server.requests.length;

    await user.click(within(bar()!).getByRole('button', { name: 'Dismiss' }));
    const ask = screen.getByRole('alertdialog', {
      name: 'Dismiss 2? This terminates 1 running agent.',
    });
    expect(commandsSince(server, before)).toEqual([]);
    await user.click(within(ask).getByRole('button', { name: 'Dismiss them' }));
    expect(openTab('session:a1f3c9e2')).toBeNull();
    // NORT-7.1's step closes alpha, so its changes tab goes too.
    expect(openTab('changes:northwind-alpha')).toBeNull();

    await waitFor(() =>
      expect(commandsSince(server, before)).toEqual([
        'POST /api/desk/task:NORT-7/dismiss',
        'POST /api/desk/task:NORT-7.1/dismiss',
      ]),
    );
    expect(dismissBodies(server, before)).toEqual([
      { chain: 'terminate' },
      { chain: 'close', worktreeId: 'northwind-alpha' },
    ]);
  });

  it('keeps a refused node selected and says why', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    server.refuse(/NORT-9\/status/, {
      status: 400,
      code: 'invalid',
      message: 'NORT-9 has a running agent',
    });
    shiftClick('NORT-9');
    shiftClick('NORT-9.1');

    await user.selectOptions(
      within(bar()!).getByRole('combobox', { name: 'Set status' }),
      'cancelled',
    );

    // One node is left, but the bar stays to say why.
    expect(await within(bar()!).findByRole('alert')).toHaveTextContent(
      'NORT-9 has a running agent',
    );
    expect(selected()).toEqual(['NORT-9']);
  });

  it('drops a node a filter hides from the selection', async () => {
    const user = userEvent.setup();
    await renderApp();
    shiftClick('NORT-7');
    shiftClick('NORT-9.1');
    const filter = await openFilter(user);
    await user.selectOptions(filter.getByLabelText('Branch'), 'northwind/feat/orders');
    await user.selectOptions(filter.getByLabelText('Branch'), '');
    await waitFor(() => expect(nodeEl('NORT-9.1')).toBeInTheDocument());
    expect(selected()).toEqual(['NORT-7']);
  });
});

describe('follows links', () => {
  /** The Link handle of a node: `follower` is the left one, `followed` the right one. */
  const handle = (taskId: string, side: 'follower' | 'followed') =>
    nodeEl(taskId)?.querySelector<HTMLElement>(`[data-link-side="${side}"]`) ?? null;

  /** Press a handle and move past the drag threshold, over `over` when given. */
  function dragFrom(taskId: string, side: 'follower' | 'followed', over?: Element) {
    fireEvent.pointerDown(handle(taskId, side)!, { button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(over ?? window, { clientX: 140, clientY: 120 });
  }

  /** The follows each PATCH since `from` wrote, by task id. */
  function followsWrites(server: FakeServer, from: number): [string, unknown][] {
    return server.requests
      .slice(from)
      .filter((r) => r.method === 'PATCH' && r.path.startsWith('/api/tasks/'))
      .map((r) => [r.path.slice('/api/tasks/'.length), (r.body as { follows?: unknown }).follows]);
  }

  /** The drawn link from `followed` to `follower`, by its hit path. */
  const linkHit = (followed: string, follower: string) =>
    document.querySelector(`[data-link="${followed}->${follower}"]`);

  it('a drag from the left handle onto a node makes that node follow this one', async () => {
    const { server } = await renderApp();
    await screen.findAllByTestId('task-node');
    const from = server.requests.length;
    dragFrom('NORT-20', 'follower', nodeEl('NORT-15')!);
    // The pressed handle stays, and the target can take the link: it lights, and shows the
    // handle where the link lands.
    expect(nodeEl('NORT-20')!.querySelector('[data-link-side="follower"]')).toHaveAttribute(
      'data-link-from',
    );
    expect(nodeEl('NORT-15')).toHaveAttribute('data-link-ok', 'followed');
    expect(screen.getByTestId('link-draft')).toBeInTheDocument();
    fireEvent.pointerUp(nodeEl('NORT-15')!);
    // The click that ends the drag opens no card.
    fireEvent.click(nodeEl('NORT-15')!);
    expect(screen.queryByRole('dialog')).toBeNull();

    await waitFor(() =>
      expect(followsWrites(server, from)).toEqual([['NORT-15', ['NORT-12', 'NORT-20']]]),
    );
    expect(nodeEl('NORT-15')).not.toHaveAttribute('data-link-ok');
    expect(document.querySelector('[data-link-from]')).toBeNull();
    expect(screen.queryByTestId('link-draft')).toBeNull();
    await waitFor(() => expect(linkHit('NORT-20', 'NORT-15')).toBeInTheDocument());
  });

  it('a drag from the right handle makes this node follow the other', async () => {
    const { server } = await renderApp();
    await screen.findAllByTestId('task-node');
    const from = server.requests.length;
    dragFrom('NORT-20', 'followed', nodeEl('NORT-7.1')!);
    expect(nodeEl('NORT-7.1')).toHaveAttribute('data-link-ok', 'follower');
    fireEvent.pointerUp(nodeEl('NORT-7.1')!);

    await waitFor(() => expect(followsWrites(server, from)).toEqual([['NORT-20', ['NORT-7.1']]]));
    await waitFor(() => expect(linkHit('NORT-7.1', 'NORT-20')).toBeInTheDocument());
  });

  it('a drop on a node that refuses the link, on the plane, or after Esc writes and opens nothing', async () => {
    const { server } = await renderApp();
    await screen.findAllByTestId('task-node');
    const from = server.requests.length;
    // NORT-9.1 follows NORT-9: NORT-9 cannot follow NORT-9.1. The target stays dark.
    dragFrom('NORT-9', 'followed', nodeEl('NORT-9.1')!);
    expect(nodeEl('NORT-9.1')).not.toHaveAttribute('data-link-ok');
    fireEvent.pointerUp(nodeEl('NORT-9.1')!);
    fireEvent.click(nodeEl('NORT-9.1')!);
    dragFrom('NORT-20', 'follower');
    fireEvent.pointerUp(screen.getByTestId('desk-world'));
    fireEvent.click(handle('NORT-20', 'follower')!);
    // Esc ends the drag: the release after it is no drop, and its click opens nothing.
    dragFrom('NORT-20', 'follower', nodeEl('NORT-15')!);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('link-draft')).toBeNull();
    fireEvent.pointerUp(nodeEl('NORT-15')!);
    fireEvent.click(handle('NORT-20', 'follower')!);
    expect(screen.queryByRole('dialog')).toBeNull();

    // A write is async: one good drop after them shows that none of them wrote.
    dragFrom('NORT-20', 'follower', nodeEl('NORT-15')!);
    fireEvent.pointerUp(nodeEl('NORT-15')!);
    await waitFor(() =>
      expect(followsWrites(server, from)).toEqual([['NORT-15', ['NORT-12', 'NORT-20']]]),
    );
  });

  it('a press that moves less than the drag threshold is no drag', async () => {
    await renderApp();
    await screen.findAllByTestId('task-node');
    fireEvent.pointerDown(handle('NORT-20', 'follower')!, {
      button: 0,
      clientX: 100,
      clientY: 100,
    });
    fireEvent.pointerMove(nodeEl('NORT-15')!, { clientX: 102, clientY: 101 });
    expect(screen.queryByTestId('link-draft')).toBeNull();
  });

  it('the × on a hovered link cuts that link and keeps the other follows', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    await screen.findAllByTestId('task-node');
    // NORT-9.1 follows NORT-20 too.
    dragFrom('NORT-9.1', 'followed', nodeEl('NORT-20')!);
    fireEvent.pointerUp(nodeEl('NORT-20')!);
    await waitFor(() => expect(linkHit('NORT-20', 'NORT-9.1')).toBeInTheDocument());
    const from = server.requests.length;
    await user.hover(linkHit('NORT-9', 'NORT-9.1')!);
    const cut = screen.getByRole('button', {
      name: 'Cut the link from Watch the migration PR to Migrate to Postgres 16',
    });
    expect(cut).toHaveAttribute('data-visible');
    await user.click(cut);

    expect(followsWrites(server, from)).toEqual([['NORT-9.1', ['NORT-20']]]);
    await waitFor(() => expect(linkHit('NORT-9', 'NORT-9.1')).toBeNull());
  });

  it('the left handle opens New work on a task that follows the node; the right on one it follows', async () => {
    const user = userEvent.setup();
    await renderApp();
    await screen.findAllByTestId('task-node');
    await user.click(screen.getByRole('button', { name: 'New task after Migrate to Postgres 16' }));

    const form = screen.getByRole('dialog', { name: 'New work' });
    expect(listChips(form, 'Follows')).toEqual(['Migrate to Postgres 16']);
    expect(listChips(form, 'Followed by')).toBeNull();
    await user.click(within(form).getByRole('button', { name: 'Close' }));

    await user.click(
      screen.getByRole('button', { name: 'New task before Watch the migration PR' }),
    );
    const again = screen.getByRole('dialog', { name: 'New work' });
    expect(listChips(again, 'Follows')).toBeNull();
    expect(listChips(again, 'Followed by')).toEqual(['Watch the migration PR']);
  });

  it('draws no handle on a free agent', async () => {
    await renderApp();
    await screen.findAllByTestId('task-node');
    expect(handle('NORT-9', 'follower')).toBeInTheDocument();
    expect(handle('f2c6a9d4', 'follower')).toBeNull();
    expect(handle('f2c6a9d4', 'followed')).toBeNull();
  });
});
