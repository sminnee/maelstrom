import { describe, expect, it } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { act } from 'react';
import type { FakeServer } from './fake/fakeServer';
import type { Worktree } from './protocol/entities';
import { makeTask, makeWorktree } from './fake/fixtures';
import { commandsSince } from './test/appHelpers';
import { renderApp } from './test/renderApp';

/** The seed holds work of two projects, so its board draws lanes. One project draws none. */
const ONE_PROJECT = '/desk/kanban?project=northwind';

const WARNING = 'main is 3 commits behind origin/main — run `mael project check northwind`';

const board = () => within(screen.getByTestId('desk-kanban'));
const lane = (name: string) => board().getByRole('group', { name });
/** The cell of zone `name` in the lane of project `project`. */
const cell = (project: string, name: string) =>
  within(lane(project)).getByRole('region', { name: `${name}, ${project}` });
const card = (id: string) =>
  document.querySelector<HTMLElement>(`[data-testid="kanban-card"][data-task-id="${id}"]`)!;
/** The task ids of the cards in a cell, top to bottom. */
const cardIds = (cellEl: HTMLElement) =>
  within(cellEl)
    .queryAllByTestId('kanban-card')
    .map((c) => c.getAttribute('data-task-id'));

/**
 * Two open northwind worktrees with no node, so both can close: charlie, with the
 * `charlie` fields over its own, and foxtrot.
 */
function twoClosable(server: FakeServer, charlie: Partial<Worktree> = {}) {
  server.change({ kind: 'worktree', ids: ['northwind-charlie', 'northwind-foxtrot'] }, (w) => {
    w.worktrees['northwind-charlie'] = {
      ...w.worktrees['northwind-charlie']!,
      isClosed: false,
      branch: 'feat/idle',
      ...charlie,
    };
    w.worktrees['northwind-foxtrot'] = makeWorktree({
      id: 'northwind-foxtrot',
      nato: 'foxtrot',
      branch: 'feat/old',
    });
  });
}

/** The close operation of a worktree, as the fake server ran it. */
const closeOp = (server: FakeServer, worktreeId: string) =>
  Object.values(server.world.operations).find(
    (op) => op.kind === 'close' && op.worktreeId === worktreeId,
  )!;

/** jsdom has no drag: a stub carries the data the way a browser would. */
function dataTransfer() {
  const data = new Map<string, string>();
  return {
    setData: (type: string, value: string) => data.set(type, value),
    getData: (type: string) => data.get(type) ?? '',
    dropEffect: 'none',
    effectAllowed: 'all',
  };
}

describe('the desk modes', () => {
  it('redirects the desk to the graph, keeping the search', async () => {
    const { router } = await renderApp({ url: '/desk?project=northwind' });
    await waitFor(() => expect(router.state.location.pathname).toBe('/desk/graph'));
    expect(router.state.location.search).toBe('?project=northwind');
    expect(screen.getByTestId('canvas')).toBeInTheDocument();
  });

  it('redirects an old card path to the same card in the graph', async () => {
    const { router } = await renderApp({ url: '/desk/task/NORT-12' });
    await waitFor(() => expect(router.state.location.pathname).toBe('/desk/graph/task/NORT-12'));
    expect(await screen.findByRole('dialog', { name: /Rotate auth tokens/ })).toBeInTheDocument();
  });

  it('switches the drawn view and the path', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp();
    const modes = screen.getByRole('group', { name: 'Desk mode' });
    expect(within(modes).getByRole('button', { name: 'Graph' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await user.click(within(modes).getByRole('button', { name: 'Kanban' }));
    expect(router.state.location.pathname).toBe('/desk/kanban');
    expect(screen.getByTestId('desk-kanban')).toBeInTheDocument();
    expect(screen.queryByTestId('canvas')).not.toBeInTheDocument();
    await user.click(within(modes).getByRole('button', { name: 'List' }));
    expect(router.state.location.pathname).toBe('/desk/list');
    expect(screen.getByTestId('deck-list')).toBeInTheDocument();
  });

  it('draws one lane with work of one project, under one head per zone with its count', async () => {
    await renderApp({ url: ONE_PROJECT });
    const heads = board().getAllByRole('heading', { level: 2 });
    expect(heads.map((h) => h.firstChild?.textContent)).toEqual([
      'Queued',
      'Next',
      'Running',
      'Built',
      'Done',
    ]);
    // NORT-20 follows nothing, so it is the one task ready to start.
    expect(within(heads[1]!).getByTestId('zone-count')).toHaveTextContent('1');
    expect(
      board()
        .getAllByRole('group')
        .map((g) => g.getAttribute('aria-label')),
    ).toEqual(['northwind']);
    expect(cardIds(cell('northwind', 'Next'))).toEqual(['NORT-20']);
  });

  it('draws a lane per project across the zone columns: a card for live work, a quiet row for the rest', async () => {
    const { server } = await renderApp({ url: '/desk/kanban' });
    const lanes = board()
      .getAllByRole('group')
      .map((g) => g.getAttribute('aria-label'));
    expect(lanes).toEqual(['maelstrom', 'northwind']);
    for (const name of lanes) {
      const zones = within(lane(name!)).getAllByRole('region');
      expect(zones.map((r) => r.getAttribute('aria-label'))).toEqual(
        ['Queued', 'Next', 'Running', 'Built', 'Done'].map((zone) => `${zone}, ${name}`),
      );
    }
    // An agent works or waits: a card with its facts and its note. Attention leads.
    expect(cardIds(cell('northwind', 'Running'))).toEqual(['NORT-12', 'NORT-7', 'NORT-9']);
    expect(card('NORT-9')).toHaveAttribute('data-prominence', 'card');
    expect(card('NORT-9')).toHaveTextContent('Rewriting the migration for the new collation.');

    // A built task with no agent is a quiet row that ends with its PR. Four done
    // tasks fold to three and a count; a worktree that holds no node can close.
    await act(async () => {
      server.change({ kind: 'task', ids: ['NORT-9.1', 'NORT-7.1', 'NORT-15', 'NORT-20'] }, (w) => {
        for (const id of ['NORT-9.1', 'NORT-7.1', 'NORT-15'])
          w.tasks[id] = { ...w.tasks[id]!, status: 'merged', done: true };
        w.tasks['NORT-20'] = {
          ...w.tasks['NORT-20']!,
          status: 'built',
          prs: [{ number: 130, url: '' }],
        };
      });
      server.change({ kind: 'desk', ids: ['task:NORT-3'] }, (w) => {
        w.desk['task:NORT-3'] = { id: 'task:NORT-3', addedAt: '2026-01-01T00:00:00Z' };
      });
      server.change({ kind: 'worktree', ids: ['northwind-charlie'] }, (w) => {
        w.worktrees['northwind-charlie']!.isClosed = false;
      });
    });
    await waitFor(() => expect(cardIds(cell('northwind', 'Built'))).toEqual(['NORT-20']));
    expect(within(card('NORT-20')).getByLabelText('PR #130')).toBeInTheDocument();
    const done = cell('northwind', 'Done');
    expect(cardIds(done)).toHaveLength(3);
    expect(done).toHaveTextContent('1 can close');

    // "1 more done" unfolds the fourth done row, and folds it again.
    const user = userEvent.setup();
    await user.click(within(done).getByRole('button', { name: '1 more done' }));
    expect(cardIds(done)).toHaveLength(4);
    const fold = within(done).getByRole('button', { name: 'Fold 1 done' });
    expect(fold).toHaveAttribute('aria-expanded', 'true');
    await user.click(fold);
    expect(cardIds(done)).toHaveLength(3);
  });

  it('closes every worktree of the can-close line, each close ended before the next starts', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp({ url: ONE_PROJECT });
    twoClosable(server);
    const done = cell('northwind', 'Done');
    await waitFor(() => expect(done).toHaveTextContent('2 can close'));

    await user.click(within(done).getByRole('button', { name: 'Close all' }));
    await waitFor(() => expect(done).not.toHaveTextContent('can close'));
    const charlie = closeOp(server, 'northwind-charlie');
    const foxtrot = closeOp(server, 'northwind-foxtrot');
    expect([charlie.state, foxtrot.state]).toEqual(['done', 'done']);
    expect(charlie.endedAt! <= foxtrot.startedAt).toBe(true);
  });

  it('expands the can-close line to each worktree, its reason and its done cards, and folds it', async () => {
    const user = userEvent.setup();
    const { server, router } = await renderApp({ url: ONE_PROJECT });
    twoClosable(server);
    act(() => {
      server.change({ kind: 'task', ids: ['NORT-50'] }, (w) => {
        w.tasks['NORT-50'] = makeTask({
          id: 'NORT-50',
          project: 'northwind',
          title: 'Old work',
          branch: 'feat/old',
          status: 'merged',
          done: true,
        });
      });
      server.change({ kind: 'desk', ids: ['task:NORT-50'] }, (w) => {
        w.desk['task:NORT-50'] = { id: 'task:NORT-50', addedAt: '2026-01-01T00:00:00Z' };
      });
    });
    const done = cell('northwind', 'Done');
    const toggle = await within(done).findByRole('button', { name: '2 can close' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(cardIds(done)).not.toContain('NORT-50');

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const group = within(done).getByRole('group', { name: 'Can close, northwind' });
    const chips = within(group).getAllByTestId('close-chip');
    // Each chip, with its reason, heads the done cards of its own worktree.
    expect(
      chips.map((c) => [
        c.getAttribute('data-worktree-id'),
        c.textContent,
        cardIds(c.parentElement!),
      ]),
    ).toEqual([
      ['northwind-charlie', 'charlieno task', []],
      ['northwind-foxtrot', 'foxtrotno task', ['NORT-50']],
    ]);

    await user.click(chips[0]!);
    expect(router.state.location.pathname).toBe('/desk/kanban/worktree/northwind-charlie');

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(within(done).queryByRole('group', { name: 'Can close, northwind' })).toBeNull();
    expect(cardIds(done)).not.toContain('NORT-50');
  });

  it('goes on past a refused close, and shows it as a row that opens the Worktree card', async () => {
    const user = userEvent.setup();
    const { server, router } = await renderApp({ url: ONE_PROJECT });
    twoClosable(server, { dirtyFiles: 2 });
    const done = cell('northwind', 'Done');
    await user.click(await within(done).findByRole('button', { name: '2 can close' }));

    await user.click(within(done).getByRole('button', { name: 'Close all' }));
    const refused = await within(done).findByRole('group', { name: 'Not closed, northwind' });
    expect(refused).toHaveTextContent('Worktree has uncommitted changes');
    // The refused worktree leaves the expanded list for the refused group.
    await waitFor(() =>
      expect(within(done).queryByRole('group', { name: 'Can close, northwind' })).toBeNull(),
    );
    await waitFor(() => expect(server.world.worktrees['northwind-foxtrot']!.isClosed).toBe(true));
    // The refused worktree leaves the count for its row.
    await waitFor(() => expect(done).not.toHaveTextContent('can close'));

    await user.click(within(refused).getByRole('button', { name: /charlie/ }));
    expect(router.state.location.pathname).toBe('/desk/kanban/worktree/northwind-charlie');
    const slot = screen.getByRole('dialog', { name: 'Worktree northwind charlie' });
    expect(within(slot).getByRole('button', { name: 'More close actions' })).toBeInTheDocument();

    // A worktree that is no longer open has no card: the slot collapses, and the row goes.
    act(() =>
      server.change({ kind: 'worktree', ids: ['northwind-charlie'] }, (w) => {
        w.worktrees['northwind-charlie']!.isClosed = true;
      }),
    );
    await waitFor(() => expect(router.state.location.pathname).toBe('/desk/kanban'));
    expect(screen.queryByTestId('slot-card')).not.toBeInTheDocument();
    expect(within(done).queryByRole('group', { name: 'Not closed, northwind' })).toBeNull();
  });

  it('marks a lane head whose project has a Project warning, in the board and the list', async () => {
    const { server, router } = await renderApp({ url: '/desk/kanban' });
    expect(board().queryByTestId('project-warning')).not.toBeInTheDocument();
    server.change({ kind: 'project', ids: ['northwind'] }, (w) => {
      w.projects.northwind!.warnings = [WARNING];
    });
    const mark = await within(lane('northwind')).findByRole('img', { name: WARNING });
    expect(mark).toHaveAttribute('title', WARNING);
    expect(within(lane('maelstrom')).queryByTestId('project-warning')).not.toBeInTheDocument();

    await act(() => router.navigate('/desk/list'));
    const northwind = within(screen.getByTestId('deck-list')).getByRole('region', {
      name: 'northwind',
    });
    expect(within(northwind).getByRole('img', { name: WARNING })).toBeInTheDocument();
  });

  it('refuses a drop in another project’s lane: a drop cannot move a task', async () => {
    const { server } = await renderApp({ url: '/desk/kanban' });
    const before = server.requests.length;
    const transfer = dataTransfer();
    fireEvent.dragStart(card('NORT-20'), { dataTransfer: transfer });
    fireEvent.dragOver(cell('maelstrom', 'Done'), { dataTransfer: transfer });
    expect(cell('maelstrom', 'Done')).not.toHaveAttribute('data-drop');
    fireEvent.drop(cell('maelstrom', 'Done'), { dataTransfer: transfer });
    fireEvent.dragEnd(card('NORT-20'), { dataTransfer: transfer });
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(commandsSince(server, before)).toEqual([]);
  });

  it('refuses a drop on Running: a drop never launches', async () => {
    const { server } = await renderApp({ url: ONE_PROJECT });
    const before = server.requests.length;
    const transfer = dataTransfer();
    fireEvent.dragStart(card('NORT-20'), { dataTransfer: transfer });
    fireEvent.dragOver(cell('northwind', 'Running'), { dataTransfer: transfer });
    expect(cell('northwind', 'Running')).not.toHaveAttribute('data-drop');
    fireEvent.drop(cell('northwind', 'Running'), { dataTransfer: transfer });
    fireEvent.dragEnd(card('NORT-20'), { dataTransfer: transfer });
    // A write goes out after an await, so let one land before asserting there is none.
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(commandsSince(server, before)).toEqual([]);
  });

  it('opens a clicked card beside it, on the mode’s own path', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp({ url: '/desk/kanban' });
    await user.click(within(card('NORT-20')).getByRole('link', { name: /Add a search/ }));
    expect(router.state.location.pathname).toBe('/desk/kanban/task/NORT-20');
    const dialog = screen.getByTestId('slot-card');
    expect(dialog).toHaveAccessibleName(/Add a search to the orders table/);
    // jsdom lays nothing out, so the test reads the card it is placed beside, not the place.
    expect(dialog).toHaveAttribute('data-anchor', 'NORT-20');
    await user.keyboard('{Escape}');
    expect(router.state.location.pathname).toBe('/desk/kanban');
    expect(screen.queryByTestId('slot-card')).not.toBeInTheDocument();
  });

  it('shows the first tool of a waiting card or row, in Seal text on the first attention item', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp({ url: '/desk/kanban' });
    const action = (id: string) =>
      card(id).querySelector<HTMLElement>('[data-testid="node-action"]');
    expect(action('NORT-7')).toHaveAttribute('data-primary');
    expect(action('NORT-12')).toHaveTextContent('Review');
    expect(action('NORT-12')).not.toHaveAttribute('data-primary');
    // A quiet row that waits on the user has its action too.
    expect(action('NORT-20')).toHaveTextContent('Start');
    await user.click(within(action('NORT-7')!).getByRole('link', { name: 'Review the plan' }));
    expect(router.state.location.pathname).toBe('/desk/kanban');
    expect(screen.queryByTestId('slot-card')).not.toBeInTheDocument();
  });

  it('names each zone tab in full off the phone', async () => {
    await renderApp({ url: '/desk/list' });
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((t) => t.textContent?.replace(/\d+$/, ''))).toEqual([
      'Queued',
      'Next',
      'Running',
      'Built',
      'Done',
    ]);
  });

  it('heads each project’s rows in the list, with work of two projects', async () => {
    await renderApp({ url: '/desk/list' });
    const list = screen.getByTestId('deck-list');
    // The list opens on Running, where both projects have work.
    const sections = within(list)
      .getAllByRole('region')
      .map((section) => [
        within(section).getByRole('heading', { level: 3 }).textContent,
        within(section)
          .getAllByTestId('deck-row')
          .map((row) => row.getAttribute('data-task-id')),
      ]);
    // A subheading counts its project's rows in the open tab. f2c6a9d4 is a free agent.
    expect(sections).toEqual([
      ['maelstrom3', ['MAEL-52', 'MAEL-40.1', 'f2c6a9d4']],
      ['northwind3', ['NORT-12', 'NORT-7', 'NORT-9']],
    ]);
  });

  it('draws no subheading in the list with work of one project', async () => {
    await renderApp({ url: '/desk/list?project=northwind' });
    const list = screen.getByTestId('deck-list');
    expect(within(list).getAllByTestId('deck-row').length).toBeGreaterThan(0);
    expect(within(list).queryByRole('heading', { level: 3 })).not.toBeInTheDocument();
  });
});
