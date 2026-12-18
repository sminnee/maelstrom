import { describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { act } from 'react';
import userEvent from '@testing-library/user-event';
import type { Agent } from './protocol/entities';
import type { FakeServer } from './fake/fakeServer';
import { makeMergeRequest } from './fake/fixtures';
import { addLinkedAndArchived, askQuestion, endTurn } from './fake/moves';
import {
  chipCount,
  exitAgent,
  expanded,
  nodeState,
  openFilter,
  tabBody,
  tabStrip,
} from './test/appHelpers';
import { clickNode, pressKey, renderApp } from './test/renderApp';

/** One headed group of the open menu of the expanded node. */
const menuGroup = (heading: string) =>
  within(within(expanded()).getByRole('group', { name: heading }));
/** The labels of one group of the open menu, in order. */
const groupLabels = (heading: string) =>
  menuGroup(heading)
    .getAllByRole('menuitem')
    .map((i) => i.getAttribute('aria-label') ?? i.textContent);
/** The body of each POST to a path that ends with `end`. */
const posted = (server: FakeServer, end: string) =>
  server.requests.filter((r) => r.method === 'POST' && r.path.endsWith(end)).map((r) => r.body);

describe('the expanded node', () => {
  it('clicking a node expands it in place with its state in words; a second click or Esc collapses it', async () => {
    const { router } = await renderApp();
    clickNode('NORT-7');
    expect(router.state.location.pathname).toBe('/desk/graph/task/NORT-7');
    const card = screen.getByRole('dialog', { name: 'Plan the order export' });
    // An attention node's state words are its attention summary.
    expect(card).toHaveTextContent('Plan awaiting review');
    expect(card).not.toHaveTextContent('awaiting-plan-review');
    expect(document.querySelector('[data-task-id="NORT-7"]')).toHaveAttribute('data-expanded');
    expect(screen.queryAllByRole('tab')).toHaveLength(0);
    clickNode('NORT-7');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(router.state.location.pathname).toBe('/desk/graph');
    clickNode('NORT-7');
    pressKey('Escape');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(router.state.location.pathname).toBe('/desk/graph');
  });

  it('collapses on a click on the canvas outside it: its lane head, the plane', async () => {
    const { router } = await renderApp();
    const outside = ['[data-testid="lane"][data-lane="northwind"]', '[data-testid="canvas-view"]'];
    for (const selector of outside) {
      clickNode('NORT-7');
      expect(router.state.location.pathname).toBe('/desk/graph/task/NORT-7');
      fireEvent.click(document.querySelector(selector)!);
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(router.state.location.pathname).toBe('/desk/graph');
    }
  });

  it('stays open on a click inside it, in the panel, or in the top bar', async () => {
    const { router } = await renderApp();
    clickNode('NORT-7');
    const card = screen.getByRole('dialog', { name: 'Plan the order export' });
    for (const target of [
      within(card).getByTestId('node-id-line'),
      screen.getByTestId('panel'),
      screen.getByTestId('top-bar'),
    ]) {
      fireEvent.click(target);
      expect(router.state.location.pathname).toBe('/desk/graph/task/NORT-7');
    }
    expect(screen.getByRole('dialog', { name: 'Plan the order export' })).toBeInTheDocument();
  });

  it('clicking the task id sets the Search to it, replacing a typed Search; a second click clears it', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp();
    const deskIds = () =>
      screen.getAllByTestId('task-node').map((node) => node.getAttribute('data-task-id'));
    await user.click(screen.getByRole('button', { name: 'Open the search' }));
    await user.type(screen.getByLabelText('Search'), 'order');
    await waitFor(() => expect(router.state.location.search).toBe('?q=order'));

    clickNode('NORT-7');
    const idButton = () =>
      within(screen.getByTestId('node-id-line')).getByRole('button', { name: 'NORT-7' });
    expect(idButton()).toHaveAttribute('aria-pressed', 'false');
    await user.click(idButton());
    expect(router.state.location.search).toBe('?q=NORT-7');
    expect(router.state.location.pathname).toBe('/desk/graph/task/NORT-7');
    expect(screen.getByLabelText('Search')).toHaveValue('NORT-7');
    expect(deskIds().sort()).toEqual(['NORT-7', 'NORT-7.1']);
    expect(idButton()).toHaveAttribute('aria-pressed', 'true');

    await user.click(idButton());
    expect(router.state.location.search).toBe('');
    expect(screen.queryByLabelText('Search')).not.toBeInTheDocument();
    expect(deskIds()).toContain('NORT-9');
    expect(idButton()).toHaveAttribute('aria-pressed', 'false');
  });

  it('opens on the card the URL names, and Back collapses a card the click opened', async () => {
    const { router } = await renderApp({ url: '/desk/task/NORT-7' });
    expect(screen.getByRole('dialog', { name: 'Plan the order export' })).toBeInTheDocument();
    clickNode('NORT-9');
    expect(router.state.location.pathname).toBe('/desk/graph/task/NORT-9');
    await act(() => router.navigate(-1));
    await waitFor(() =>
      expect(screen.getByRole('dialog', { name: 'Plan the order export' })).toBeInTheDocument(),
    );
  });

  it('replaces the location of a card whose node a filter hides', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp({ url: '/desk/task/NORT-7' });
    const filter = await openFilter(user);
    await user.selectOptions(filter.getByLabelText('Project'), 'maelstrom');
    await waitFor(() => expect(router.state.location.pathname).toBe('/desk/graph'));
    expect(router.state.historyAction).toBe('REPLACE');
    expect(screen.queryByRole('dialog', { name: 'Plan the order export' })).toBeNull();
  });

  it('links the PR at its own URL, in a new tab, in the facts', async () => {
    await renderApp();
    clickNode('NORT-12');
    const facts = within(expanded()).getByTestId('node-pr');
    const link = within(facts).getByRole('link', { name: 'PR #118, CI running' });
    // The state of the PR is in words beside its number.
    expect(facts).toHaveTextContent('Checks run');
    expect(link).toHaveAttribute('href', 'https://github.com/acme/northwind/pull/118');
    expect(link).toHaveAttribute('target', '_blank');
  });

  it('names the worktree and its branch, and draws no worktree or Documents row on a node with none', async () => {
    await renderApp();
    clickNode('NORT-12');
    expect(within(expanded()).getByTestId('node-worktree')).toHaveTextContent(
      'deltafeat/rotate-auth-tokens-for-every-service',
    );
    clickNode('NORT-15');
    expect(within(expanded()).queryByTestId('node-worktree')).toBeNull();
    // NORT-15 has no document either: no Documents row.
    expect(within(expanded()).queryByTestId('node-documents')).toBeNull();
  });

  it('has one primary button: the first tool of an attention card with no Decision on it', async () => {
    await renderApp();
    const lead = () => within(expanded()).getByTestId('node-commands').dataset.lead;
    // NORT-12 waits on a document review, and no request of its agent waits.
    clickNode('NORT-12');
    expect(within(expanded()).getByRole('link', { name: 'Review' })).toBeInTheDocument();
    expect(lead()).toBe('primary');
    // NORT-7's plan review is a Decision on the card: the Decision holds the answer.
    clickNode('NORT-7');
    await waitFor(() => expect(lead()).toBe('ink'));
    // NORT-9 works: its first tool opens the session, in Ink.
    clickNode('NORT-9');
    expect(within(expanded()).getByRole('link', { name: 'Open the session' })).toBeInTheDocument();
    expect(lead()).toBe('ink');
  });

  it("lists the node's documents in a quiet row, each opening its tab", async () => {
    const user = userEvent.setup();
    await renderApp();
    clickNode('NORT-12');
    const row = within(expanded()).getByTestId('node-documents');
    expect(
      within(row)
        .getAllByRole('link')
        .map((l) => [l.textContent, l.getAttribute('aria-label')]),
    ).toEqual([
      ['Document · v1', 'What is red on PR #118 v1 · draft'],
      ['Task set · v1', 'Iteration 2 v1 · awaiting review'],
    ]);

    await user.click(within(row).getByRole('link', { name: 'What is red on PR #118 v1 · draft' }));

    await waitFor(() =>
      expect(
        within(tabStrip()).getByRole('tab', { selected: true }).getAttribute('data-tab-key'),
      ).toBe('document:doc-nort12-notes'),
    );
  });

  it('a linked document on the row opens at the heading it links', async () => {
    const user = userEvent.setup();
    const { server, router } = await renderApp();
    addLinkedAndArchived(server);
    clickNode('NORT-7');
    const row = await within(expanded()).findByTestId('node-documents');

    await user.click(await within(row).findByRole('link', { name: 'Setup #install v1 · draft' }));

    await waitFor(() =>
      expect(new URLSearchParams(router.state.location.search).get('panel')).toBe(
        'document/stored-setup#install',
      ),
    );
  });

  it('approving a plan from the expanded node clears the attention on the node and the chip', async () => {
    const user = userEvent.setup();
    await renderApp();
    const before = chipCount();
    expect(clickNode('NORT-7')).toHaveAttribute('data-state', 'needs-attention');
    // The decision fetches the agent's detail, so the prompt follows the card.
    await user.click(await within(expanded()).findByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(nodeState('NORT-7')).not.toBe('needs-attention'));
    expect(chipCount()).toBe(before - 1);
  });

  it('a plan-mode build task says build once its plan is approved', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    const words = () =>
      document.querySelector('[data-task-id="NORT-7"] [data-testid="node-facts"] > span')
        ?.textContent;
    server.world.tasks['NORT-7'] = { ...server.world.tasks['NORT-7']!, command: '', mode: 'plan' };
    server.change({ kind: 'task', ids: ['NORT-7'] });
    // The plan review waits on the user, so the words name the wait.
    await waitFor(() => expect(words()).toBe('Plan awaiting review'));
    clickNode('NORT-7');
    await user.click(await within(expanded()).findByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(words()).toMatch(/^build/i));
  });

  it('a refused approve shows Failed on the button and leaves the node needing attention', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    server.refuse(/POST \/api\/agents\/[^/]+\/approve$/, {
      status: 409,
      code: 'stale_request',
      message: 'Request is no longer pending',
    });
    expect(clickNode('NORT-7')).toHaveAttribute('data-state', 'needs-attention');
    await user.click(await within(expanded()).findByRole('button', { name: 'Approve' }));
    const failed = await within(expanded()).findByRole('button', { name: 'Failed' });
    expect(failed).toHaveAttribute('title', 'Request is no longer pending');
    expect(nodeState('NORT-7')).toBe('needs-attention');
  });

  // Until the agent's detail holds the wait, no Decision draws: the note and the first tool stand in.
  it('shows the note and a primary first tool while the waiting agent has no detail yet', async () => {
    const { server } = await renderApp();
    server.refuse(/GET \/api\/agents\/[^/]+$/, { status: 502, code: 'unavailable' });
    clickNode('NORT-7');
    const card = expanded();
    expect(within(card).getByTestId('node-commands').dataset.lead).toBe('primary');
    expect(within(card).queryByTestId('decision')).toBeNull();
    expect(within(card).getByText('Now')).toBeInTheDocument();
  });

  it('shows the last messages and tool calls before its question, then the prompt; Answer clears the attention', async () => {
    const user = userEvent.setup();
    await renderApp();
    clickNode('MAEL-52');
    const card = expanded();
    const prompt = await within(card).findByTestId('question-prompt');
    expect(card).toHaveTextContent('Before this');
    expect(card).toHaveTextContent('Two grouping defaults are plausible');
    // The Read call before that message: a decision shows what was done too.
    expect(within(card).getByTestId('decision-context')).toHaveTextContent(
      'orchestrator-ui/PRODUCT.md',
    );
    await user.click(within(prompt).getAllByRole('radio')[0]!);
    await user.click(within(prompt).getByRole('button', { name: 'Answer' }));
    await waitFor(() => expect(nodeState('MAEL-52')).not.toBe('needs-attention'));
  });

  it('Decline denies the question with the fixed reason and clears the attention', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    clickNode('MAEL-52');
    const prompt = await within(expanded()).findByTestId('question-prompt');
    await user.click(within(prompt).getByRole('button', { name: 'Decline' }));
    await waitFor(() => expect(nodeState('MAEL-52')).not.toBe('needs-attention'));
    const deny = server.requests.find((r) => r.path.endsWith('/deny'));
    // The one question now filed as declined is the one the deny named.
    const declined = Object.values(server.transcripts)
      .flatMap((t) => t.items)
      .filter((i) => i.type === 'question' && i.declined);
    expect(declined).toHaveLength(1);
    expect(deny?.body).toEqual({
      requestId: (declined[0] as { requestId: string }).requestId,
      reason: 'The user declined to answer.',
    });
    expect(server.requests.some((r) => r.path.endsWith('/interrupt'))).toBe(false);
  });

  it('Decline & stop interrupts the agent, and the attention clears', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    clickNode('MAEL-52');
    const prompt = await within(expanded()).findByTestId('question-prompt');
    await user.click(within(prompt).getByRole('button', { name: 'More ways to decline' }));
    await user.click(within(prompt).getByRole('menuitem', { name: 'Decline & stop' }));
    await waitFor(() => expect(nodeState('MAEL-52')).not.toBe('needs-attention'));
    expect(server.requests.some((r) => r.path.endsWith('/interrupt'))).toBe(true);
    expect(server.requests.some((r) => r.path.endsWith('/deny'))).toBe(false);
  });

  it('answers a question that sits behind a newer permission, and approves the permission', async () => {
    // The agent reports the newer permission while the question is still open,
    // so each reply must be judged by the request it names — see CONTEXT.md,
    // "Wait kind".
    const user = userEvent.setup();
    const { server } = await renderApp();
    server.append('b7d2e4a0', {
      id: 'b7d2e4a0-p',
      ts: '',
      type: 'permission_request',
      requestId: 'req-mael52-p',
      tool: 'Bash',
      input: { command: 'pnpm test' },
      description: 'Run the web suite',
    });
    server.change({ kind: 'agent', ids: ['b7d2e4a0'] }, (w) => {
      w.agents['b7d2e4a0'] = {
        ...w.agents['b7d2e4a0']!,
        state: 'awaiting-permission',
        pendingRequestIds: ['req-mael52-q', 'req-mael52-p'],
      };
    });
    clickNode('MAEL-52');
    const card = expanded();

    // The question came first, so it is the Decision; the permission folds to one row.
    const prompt = await within(card).findByTestId('question-prompt');
    expect(await within(card).findByTestId('more-waits')).toHaveTextContent(
      '1 more wait: Permission',
    );
    expect(within(card).getAllByTestId('decision')).toHaveLength(1);
    // One primary button in the view: the question's.
    expect(card.querySelectorAll('[data-variant="primary"]')).toHaveLength(1);
    await user.click(within(prompt).getAllByRole('radio')[0]!);
    await user.click(within(prompt).getByRole('button', { name: 'Answer' }));
    await waitFor(() =>
      expect(within(card).queryByTestId('question-prompt')).not.toBeInTheDocument(),
    );

    await user.click(await within(card).findByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(nodeState('MAEL-52')).not.toBe('needs-attention'));
  });

  it('remembers a permission from its remember button, and posts remember', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    server.append('b7d2e4a0', {
      id: 'b7d2e4a0-p',
      ts: '',
      type: 'permission_request',
      requestId: 'req-mael52-p',
      tool: 'Bash',
      input: { command: 'pnpm test' },
      description: 'Run the web suite',
      remember: 'Always allow Bash(pnpm test:*)',
    });
    server.change({ kind: 'agent', ids: ['b7d2e4a0'] }, (w) => {
      w.agents['b7d2e4a0'] = {
        ...w.agents['b7d2e4a0']!,
        state: 'awaiting-permission',
        pendingRequestIds: ['req-mael52-p'],
      };
    });
    clickNode('MAEL-52');

    await user.click(
      await within(expanded()).findByRole('button', { name: 'Always allow Bash(pnpm test:*)' }),
    );
    await waitFor(() =>
      expect(server.requests.find((r) => r.path.endsWith('/approve'))?.body).toEqual({
        requestId: 'req-mael52-p',
        remember: true,
      }),
    );
  });

  // The server needs a reason, so an empty field denies with a stand-in.
  it('denies a permission with an empty field, and the server takes it', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    server.append('b7d2e4a0', {
      id: 'b7d2e4a0-p',
      ts: '',
      type: 'permission_request',
      requestId: 'req-mael52-p',
      tool: 'Bash',
      input: { command: 'pnpm test' },
      description: 'Run the web suite',
    });
    server.change({ kind: 'agent', ids: ['b7d2e4a0'] }, (w) => {
      w.agents['b7d2e4a0'] = {
        ...w.agents['b7d2e4a0']!,
        state: 'awaiting-permission',
        pendingRequestIds: ['req-mael52-p'],
      };
    });
    clickNode('MAEL-52');

    await user.click(await within(expanded()).findByRole('button', { name: 'Deny' }));
    // Taken: the permission's Decision goes, and no Failed shows in its place.
    await waitFor(() =>
      expect(within(expanded()).queryByTestId('decision')?.dataset.kind).not.toBe(
        'permission_request',
      ),
    );
    expect(within(expanded()).queryByRole('button', { name: 'Failed' })).toBeNull();
    expect(server.requests.find((r) => r.path.endsWith('/deny'))?.body).toEqual({
      requestId: 'req-mael52-p',
      reason: 'The user denied this and gave no reason.',
    });
  });

  it('cancels a queued task from the menu', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    clickNode('NORT-9.1');
    await user.click(within(expanded()).getByRole('button', { name: 'More actions' }));
    await user.click(menuGroup('End the work').getByRole('menuitem', { name: 'Cancel the task' }));
    await waitFor(() =>
      expect(
        server.requests.find((r) => r.method === 'POST' && r.path.endsWith('NORT-9.1/status'))
          ?.body,
      ).toEqual({ status: 'cancelled' }),
    );
  });

  it('reopens a built task from the menu', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    server.change({ kind: 'task', ids: ['NORT-15'] }, (w) => {
      w.tasks['NORT-15'] = { ...w.tasks['NORT-15']!, status: 'built' };
    });
    await waitFor(() =>
      expect(document.querySelector('[data-task-id="NORT-15"]')).toHaveAttribute(
        'data-zone',
        'built',
      ),
    );
    clickNode('NORT-15');
    await user.click(within(expanded()).getByRole('button', { name: 'More actions' }));
    await user.click(menuGroup('Task').getByRole('menuitem', { name: 'Reopen the task' }));
    await waitFor(() =>
      expect(
        server.requests.find((r) => r.method === 'POST' && r.path.endsWith('NORT-15/status'))?.body,
      ).toEqual({ status: 'in-progress' }),
    );
  });

  it('shows a refused move on its menu item, and keeps the card open', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    server.refuse(/\/status$/, {
      status: 409,
      code: 'not_actionable',
      message: 'That task cannot move yet',
    });
    clickNode('NORT-9.1');
    await user.click(within(expanded()).getByRole('button', { name: 'More actions' }));
    await user.click(within(expanded()).getByRole('menuitem', { name: 'Cancel the task' }));

    const item = await within(expanded()).findByRole('menuitem', { name: 'Cancel the task' });
    await waitFor(() => expect(item).toHaveAttribute('title', 'That task cannot move yet'));
    expect(within(item).getByRole('alert')).toHaveTextContent('Failed');
    expect(screen.getByRole('dialog', { name: 'Watch the migration PR' })).toBeInTheDocument();
  });

  it('opens the task editor from the card in edit mode, the same dialog the task list opens', async () => {
    const user = userEvent.setup();
    await renderApp();
    clickNode('NORT-9');

    await user.click(within(expanded()).getByRole('button', { name: 'More actions' }));
    await user.click(within(expanded()).getByRole('menuitem', { name: 'Edit the task' }));

    const editor = await screen.findAllByRole('dialog', { name: 'Migrate to Postgres 16' });
    // The card is one dialog, the editor another; the editor's Title field is
    // what proves the second one opened.
    expect(editor).toHaveLength(2);
    const withTitle = editor.find((d) => within(d).queryByLabelText('Title'));
    expect(withTitle).toBeDefined();
    expect(within(withTitle!).getByLabelText('Title')).toHaveValue('Migrate to Postgres 16');
    expect(within(withTitle!).getByLabelText('Title')).not.toHaveAttribute('readonly');
    expect(within(withTitle!).getByRole('button', { name: 'Save' })).toBeInTheDocument();
  });

  it('has no Edit the task on a free agent, which has no task to open', async () => {
    const user = userEvent.setup();
    await renderApp();
    clickNode('f2c6a9d4');
    await user.click(within(expanded()).getByRole('button', { name: 'More actions' }));
    expect(within(expanded()).queryByRole('menuitem', { name: 'Edit the task' })).toBeNull();
  });
});

/** Put NORT-9's agent's last message `minutesAgo`, in whatever `state`. */
function spokeAt(server: FakeServer, minutesAgo: number, state: Agent['state']) {
  server.change({ kind: 'agent', ids: ['d9a4c7f1'] }, (w) => {
    const agent = w.agents['d9a4c7f1']!;
    agent.lastMessageAt = new Date(Date.now() - minutesAgo * 60_000).toISOString();
    agent.state = state;
  });
}

describe('the facts and the tools of the expanded node', () => {
  it('says the status of the task in a tag, and the state of the agent in words', async () => {
    await renderApp();
    // NORT-9's agent works.
    clickNode('NORT-9');
    expect(within(expanded()).getByTestId('node-id-line')).toHaveTextContent('In progress');
    expect(within(expanded()).getByTestId('node-state')).toHaveTextContent(/^Agent works/);
    // NORT-15 is not started.
    clickNode('NORT-15');
    expect(within(expanded()).getByTestId('node-id-line')).toHaveTextContent('Todo');
    expect(within(expanded()).getByTestId('node-state')).toHaveTextContent('No agent');
    // NORT-7's agent waits on the user, and the words name the wait.
    clickNode('NORT-7');
    expect(within(expanded()).getByTestId('node-state')).toHaveTextContent(
      'Agent waits · Plan awaiting review',
    );
  });

  it("has the worktree's actions in its menu, and Sync's squash option syncs the worktree", async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    // NORT-12 waits on a document review: its row names the session and the changes.
    clickNode('NORT-12');
    await user.click(within(expanded()).getByRole('button', { name: 'More actions' }));
    expect(groupLabels('Open')).toContain('Open in cmux');
    expect(groupLabels('Env')).toContain('Restart the env');
    expect(groupLabels('Branch').slice(0, 2)).toEqual(['Sync', 'and squash']);

    await user.click(menuGroup('Branch').getByRole('menuitem', { name: 'and squash' }));
    await waitFor(() => expect(posted(server, '/sync')).toEqual([{ mode: 'squash' }]));
  });

  it('lists the documents of the node in the Documents tool, and opens the one picked', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    server.change({ kind: 'document', ids: ['stored-notes'] }, (w) => {
      w.documents['stored-notes'] = {
        ...w.documents['doc-nort12-notes']!,
        id: 'stored-notes',
        taskId: 'MAEL-52',
        group: { id: 'stored-notes', title: 'Notes', position: 0 },
      };
    });
    // MAEL-52 waits on a question: Documents is beside its first tool.
    clickNode('MAEL-52');
    const row = within(within(expanded()).getByTestId('node-commands'));
    await user.click(await row.findByRole('button', { name: /Documents/ }));
    const item = row.getByRole('menuitem', { name: 'Document · v1' });
    // The short label stands in the menu; the full label describes it.
    expect(item).toHaveAccessibleDescription('What is red on PR #118 v1 · draft');
    await user.click(item);
    await waitFor(() =>
      expect(
        within(tabStrip()).getByRole('tab', { selected: true }).getAttribute('data-tab-key'),
      ).toBe('document:stored-notes'),
    );
  });

  it('has no Documents tool on a node with no document', async () => {
    await renderApp();
    // MAEL-52 waits on a question: Documents is in the rank of its row, and it has none.
    clickNode('MAEL-52');
    const row = within(within(expanded()).getByTestId('node-commands'));
    expect(row.getByRole('link', { name: 'Changes' })).toBeInTheDocument();
    expect(row.queryByRole('button', { name: /Documents/ })).toBeNull();
  });

  it.each([
    ['a ready PR', { prState: 'ready' }, 'built'],
    ['a ready draft PR', { prState: 'ready', prDraft: true }, 'built-checks'],
    ['a passed Merge request', { mergeRequest: { status: 'passed' } }, 'built'],
    ['a failed Merge request', { mergeRequest: { status: 'failed' } }, 'built-checks'],
  ] as const)('gives a built task with %s its stage', async (_name, over, stage) => {
    const user = userEvent.setup();
    const { server } = await renderApp({ scenario: 'every-state' });
    // NORT-40 is built, and the checks of its PR run.
    const { mergeRequest, ...pr } = { mergeRequest: undefined, ...over };
    act(() => {
      server.change({ kind: 'worktree', ids: ['northwind-quebec'] }, (w) => {
        w.worktrees['northwind-quebec'] = {
          ...w.worktrees['northwind-quebec']!,
          ...pr,
          mergeRequest: mergeRequest
            ? makeMergeRequest({ task: 'NORT-40', ...mergeRequest })
            : null,
        };
      });
    });
    clickNode('NORT-40');
    const row = within(expanded()).getByTestId('node-commands');
    // Each of the two cases that keep the stage shows the change in another place.
    if ('prDraft' in pr)
      await waitFor(() =>
        expect(within(expanded()).getByTestId('node-pr')).toHaveTextContent('Draft'),
      );
    if (mergeRequest?.status === 'failed') {
      // A Merge request that did not pass keeps its next action, in the menu.
      await user.click(within(row).getByRole('button', { name: 'More actions' }));
      await waitFor(() => expect(groupLabels('Branch')).toContain('Rebuild'));
    }
    await waitFor(() => expect(row).toHaveAttribute('data-stage', stage));
    expect(!!within(row).queryByRole('button', { name: /^Merge/ })).toBe(stage === 'built');
  });

  it('starts a stopped env from the Dev env tool', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    // NORT-9's agent works: the dev env is beside its first tool.
    clickNode('NORT-9');
    const row = within(within(expanded()).getByTestId('node-commands'));
    expect(row.queryByRole('link', { name: 'Dev env' })).toBeNull();
    await user.click(row.getByRole('button', { name: 'Start the env' }));
    await waitFor(() => expect(posted(server, '/env')).toEqual([{ action: 'start' }]));
  });

  it('opens the dev env from the Dev env tool when the env runs', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    const id = 'northwind-bravo';
    server.change({ kind: 'worktree', ids: [id] }, (w) => {
      w.worktrees[id] = {
        ...w.worktrees[id]!,
        env: {
          state: 'running',
          services: [{ name: 'web', optional: false, running: true, url: 'http://web.test' }],
        },
      };
    });
    clickNode('NORT-9');
    const row = within(within(expanded()).getByTestId('node-commands'));
    await user.click(await row.findByRole('link', { name: 'Dev env' }));
    expect(row.queryByRole('button', { name: 'Start the env' })).toBeNull();
    await waitFor(() =>
      expect(
        within(tabStrip()).getByRole('tab', { selected: true }).getAttribute('data-tab-key'),
      ).toBe(`devenv:${id}:web`),
    );
  });
});

describe('how long since the agent spoke', () => {
  it('shows the age of the last message beside the heading', async () => {
    const { server } = await renderApp();
    spokeAt(server, 12, 'processing');
    clickNode('NORT-9');
    await waitFor(() =>
      expect(within(expanded()).getByTestId('now-age')).toHaveTextContent('12m ago'),
    );
  });

  it('shows no age at all for an agent that has said nothing', async () => {
    const { server } = await renderApp();
    server.change({ kind: 'agent', ids: ['d9a4c7f1'] }, (w) => {
      w.agents['d9a4c7f1']!.lastMessageAt = '';
    });
    clickNode('NORT-9');
    await waitFor(() => expect(within(expanded()).queryByTestId('now-age')).toBeNull());
  });

  it('marks a working agent once it has been silent ten minutes', async () => {
    const { server } = await renderApp();
    spokeAt(server, 11, 'processing');
    clickNode('NORT-9');
    await waitFor(() =>
      expect(within(expanded()).getByTestId('now-age').closest('[data-silent]')).not.toBeNull(),
    );
  });

  it('leaves an idle agent unmarked however long it has been silent', async () => {
    const { server } = await renderApp();
    spokeAt(server, 240, 'idle');
    clickNode('NORT-9');
    await waitFor(() => {
      const age = within(expanded()).getByTestId('now-age');
      expect(age).toHaveTextContent('4h ago');
      expect(age.closest('[data-silent]')).toBeNull();
    });
  });
});

describe('what an unanswered agent last said', () => {
  it('leaves a partial message out of its recent messages', async () => {
    const { server } = await renderApp();
    const said = { ts: '', type: 'message' as const, role: 'assistant' as const };
    server.append('c3e8f1b5', { ...said, id: 'c3e8f1b5-whole', markdown: 'The tests pass.' });
    server.append('c3e8f1b5', {
      ...said,
      id: 'c3e8f1b5-partial',
      markdown: 'The restamp is half',
      partial: true,
    });
    act(() => endTurn(server));
    clickNode('MAEL-40.1');

    const list = await within(expanded()).findByTestId('recent-messages');
    expect(list).toHaveTextContent('The tests pass.');
    expect(list).not.toHaveTextContent('The restamp is half');

    // The same item, once the message is whole.
    act(() =>
      server.patch('c3e8f1b5', 'c3e8f1b5-partial', {
        markdown: 'The restamp is written.',
        partial: false,
      }),
    );
    await waitFor(() => expect(list).toHaveTextContent('The restamp is written.'));
  });

  it('shows its recent messages in place of the one-line Now block', async () => {
    const { server } = await renderApp();
    server.append('c3e8f1b5', {
      id: 'c3e8f1b5-asks',
      ts: '',
      type: 'message',
      role: 'assistant',
      markdown: 'The tests pass. Do you want the restamp on every HEAD move?',
    });
    act(() => endTurn(server));
    clickNode('MAEL-40.1');

    const list = await within(expanded()).findByTestId('recent-messages');
    // The earlier message is not the agent's `lastMessage`: only the
    // transcript holds it.
    expect(list).toHaveTextContent('Adding the HEAD staleness check to the index reader.');
    expect(list).toHaveTextContent('Do you want the restamp on every HEAD move?');
    const card = expanded();
    expect(card).toHaveTextContent('Agent unanswered');
    expect(card).toHaveTextContent('Last said');
    expect(within(card).getByTestId('now-age')).toBeInTheDocument();

    // A reply starts a turn, and the transcript is loaded by now: the list
    // goes because of the state, not because there is nothing to list.
    act(() => {
      server.change({ kind: 'agent', ids: ['c3e8f1b5'] }, (w) => {
        w.agents['c3e8f1b5'] = { ...w.agents['c3e8f1b5']!, state: 'processing' };
      });
    });
    await waitFor(() => expect(within(expanded()).queryByTestId('recent-messages')).toBeNull());
    expect(expanded()).toHaveTextContent('Now');
  });

  it('takes a reply on the card, with no session open', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    act(() => endTurn(server));
    clickNode('MAEL-40.1');

    const box = await within(expanded()).findByTestId('unanswered');
    const field = within(box).getByRole('textbox', { name: 'Reply to agent' });
    await user.type(field, 'Restamp on every move.');
    await user.click(within(box).getByRole('button', { name: 'Send' }));

    await waitFor(() =>
      expect(server.requests.find((r) => r.path === '/api/agents/c3e8f1b5/say')?.body).toEqual({
        text: 'Restamp on every move.',
      }),
    );
    expect(screen.queryByTestId('session-tab')).toBeNull();
    // The fake's `say` starts no turn, so the box is still here to read.
    await waitFor(() => expect(field).toHaveValue(''));
  });

  it('holds the reply apart from the message typed in the session tab', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    act(() => endTurn(server));
    clickNode('MAEL-40.1');
    await user.click(within(expanded()).getByRole('link', { name: 'Open the session' }));
    const message = screen.getByRole('textbox', { name: 'Message to agent' });
    await user.type(message, 'A draft.');
    // Past the write delay, so the draft is in storage when the card mounts.
    await new Promise((r) => setTimeout(r, 400));
    clickNode('MAEL-40.1');
    clickNode('MAEL-40.1');

    // Both are mounted for one agent. On one key the card would open with
    // the draft, and a send from it would leave the draft in the session tab.
    const box = await within(expanded()).findByTestId('unanswered');
    expect(within(box).getByRole('textbox', { name: 'Reply to agent' })).toHaveValue('');
    expect(message).toHaveValue('A draft.');
  });

  it('shows the last message in the box until the transcript arrives', async () => {
    const { server } = await renderApp({ transcripts: {} });
    act(() => endTurn(server));
    clickNode('MAEL-40.1');

    const box = await within(expanded()).findByTestId('unanswered');
    expect(within(box).getByTestId('recent-messages')).toHaveTextContent(
      'Adding the HEAD staleness check',
    );
    expect(within(box).getByRole('textbox', { name: 'Reply to agent' })).toBeInTheDocument();
  });
});

describe('Last said', () => {
  const asks = {
    id: 'c3e8f1b5-asks',
    ts: '',
    type: 'message' as const,
    role: 'assistant' as const,
    markdown: 'The tests pass. Do you want the restamp on every HEAD move?',
  };

  it("on Needs you, shows an unanswered agent's messages from its transcript, and a Session link", async () => {
    const user = userEvent.setup();
    const { server, router } = await renderApp({ url: '/needs' });
    server.append('c3e8f1b5', asks);
    act(() => endTurn(server));
    const selector = '[data-testid="need"][data-task-id="MAEL-40.1"]';
    await waitFor(() => expect(document.querySelector(selector)).not.toBeNull());
    const card = within(document.querySelector<HTMLElement>(selector)!);
    // The earlier message is not the agent's `lastMessage`: only the transcript holds it.
    await waitFor(() =>
      expect(card.getByTestId('recent-messages')).toHaveTextContent(
        'Adding the HEAD staleness check to the index reader.',
      ),
    );
    expect(card.getByTestId('recent-messages')).toHaveTextContent('every HEAD move?');
    expect(card.getByRole('textbox', { name: 'Reply to agent' })).toBeInTheDocument();
    await user.click(card.getByRole('link', { name: 'Session' }));
    expect(router.state.location.search).toContain('panel=session/c3e8f1b5');
  });

  it('shows what a stopped agent last said in place of its cut-short note, clamped', async () => {
    // A tall body: `useExpandableClamp` clamps it.
    vi.spyOn(HTMLDivElement.prototype, 'scrollHeight', 'get').mockReturnValue(400);
    const { server } = await renderApp();
    server.append('c3e8f1b5', asks);
    act(() => exitAgent(server, 'c3e8f1b5'));
    clickNode('MAEL-40.1');
    const body = await within(expanded()).findByTestId('recent-messages');
    expect(body).toHaveTextContent('every HEAD move?');
    await waitFor(() => expect(body).toHaveAttribute('aria-expanded', 'false'));
    expect(expanded()).toHaveTextContent('Last said');
    expect(within(expanded()).queryByRole('textbox', { name: 'Reply to agent' })).toBeNull();
  });
});

describe('what the agent says it is doing', () => {
  /** Give NORT-9's agent a note, written `minutesAgo`. */
  function noted(server: FakeServer, note: string, minutesAgo = 0) {
    server.change({ kind: 'agent', ids: ['d9a4c7f1'] }, (w) => {
      const agent = w.agents['d9a4c7f1']!;
      agent.lastNote = note;
      agent.lastNoteAt = new Date(Date.now() - minutesAgo * 60_000).toISOString();
    });
  }

  it('shows the note in place of the last message', async () => {
    const { server } = await renderApp();
    noted(server, 'Rebasing onto main, then re-running the port test');
    clickNode('NORT-9');
    await waitFor(() => {
      const card = expanded();
      expect(card).toHaveTextContent('Rebasing onto main, then re-running the port test');
      // The seed's last message for this agent, which the note displaces.
      expect(card).not.toHaveTextContent('Rewriting the migration for the new collation.');
    });
  });

  it('falls back to the last message once a note is cleared', async () => {
    // Asserting the seed would pass with the fallback deleted: its `lastNote`
    // is already empty. Setting a note and clearing it exercises the branch.
    const { server } = await renderApp();
    noted(server, 'Rebasing onto main');
    clickNode('NORT-9');
    await waitFor(() => expect(expanded()).toHaveTextContent('Rebasing onto main'));
    noted(server, '');
    await waitFor(() => {
      const card = expanded();
      expect(card).toHaveTextContent('Rewriting the migration for the new collation.');
      expect(card).not.toHaveTextContent('Rebasing onto main');
    });
  });

  it('still dates the block from the last message, not the note', async () => {
    // A note is not speech. Dating the block from the note would make an agent
    // that noted once look alive for ever, which is the failure this shows.
    const { server } = await renderApp();
    spokeAt(server, 40, 'processing');
    noted(server, 'Waiting on the test run', 1);
    clickNode('NORT-9');
    await waitFor(() =>
      expect(within(expanded()).getByTestId('now-age')).toHaveTextContent('40m ago'),
    );
  });

  it('still marks a working agent silent when only its note is recent', async () => {
    const { server } = await renderApp();
    spokeAt(server, 30, 'processing');
    noted(server, 'Still going', 0);
    clickNode('NORT-9');
    await waitFor(() =>
      expect(within(expanded()).getByTestId('now-age').closest('[data-silent]')).not.toBeNull(),
    );
  });

  it('marks the note as the agents own summary, apart from its last words', async () => {
    const { server } = await renderApp();
    noted(server, 'Reading the reducer');
    clickNode('NORT-9');
    await waitFor(() =>
      expect(
        within(expanded()).getByText('Reading the reducer').closest('[data-note]'),
      ).not.toBeNull(),
    );
  });
});

describe('the state in words', () => {
  /**
   * The question on the Decision card at the tab foot. Until the agent's detail
   * holds the wait, the transcript row draws the prompt; the card then takes it
   * and the row's buttons go. A test that clicks the row's button can lose that
   * race on a slow run.
   */
  const footDecision = () => within(tabBody()).findByTestId('decision');

  it('the session tab names the wait when its agent is blocked on the user', async () => {
    const { server } = await renderApp();
    askQuestion(server);
    clickNode('NORT-9');
    await userEvent
      .setup()
      .click(await within(expanded()).findByRole('link', { name: 'Open the session' }));
    // The head names the wait as the node does: the question it asks.
    await waitFor(() =>
      expect(within(tabBody()).getByTestId('session-state')).toHaveTextContent('Which columns?'),
    );
    expect(within(tabBody()).getByTestId('session-state')).not.toHaveTextContent('Working');
  });

  // NORT-12 waits on a document review: its agent's state names no wait, the node look does.
  it('the session tab marks the words as an attention item when the node waits on the user', async () => {
    await renderApp({ url: '/desk/graph?panel=session/e5b1d8c3' });
    const state = await within(tabBody()).findByTestId('session-state');
    await waitFor(() => expect(state).toHaveAttribute('data-needs'));
  });

  it('the session tab leaves the words plain while the agent works', async () => {
    // MAEL-40.1's agent works in the seed.
    await renderApp({ url: '/desk/graph?panel=session/c3e8f1b5' });
    const state = await within(tabBody()).findByTestId('session-state');
    expect(state).not.toHaveAttribute('data-needs');
  });

  it('the session tab declines its question, and the transcript then reads Declined', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    askQuestion(server);
    clickNode('NORT-9');
    await user.click(await within(expanded()).findByRole('link', { name: 'Open the session' }));
    // The tab owns the prompt only while no node is expanded on its agent.
    pressKey('Escape');
    await user.click(within(await footDecision()).getByRole('button', { name: 'Decline' }));
    expect(await within(tabBody()).findByTestId('question-declined')).toHaveTextContent('Declined');
    expect(server.requests.find((r) => r.path.endsWith('/deny'))?.body).toEqual({
      requestId: 'req-nort9-q',
      reason: 'The user declined to answer.',
    });
  });

  it('Decline & stop from the session tab settles the question as interrupted', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    askQuestion(server);
    clickNode('NORT-9');
    await user.click(await within(expanded()).findByRole('link', { name: 'Open the session' }));
    pressKey('Escape');
    const decision = await footDecision();
    await user.click(within(decision).getByRole('button', { name: 'More ways to decline' }));
    await user.click(within(decision).getByRole('menuitem', { name: 'Decline & stop' }));
    expect(await within(tabBody()).findByTestId('question-declined')).toHaveTextContent(
      'Declined · Interrupted by user',
    );
  });
});

describe('drift between the task file and the agent', () => {
  /** Stop MAEL-40.1's agent cleanly, leaving the task in-progress. */
  function stopAgent(server: FakeServer) {
    server.change({ kind: 'agent', ids: ['c3e8f1b5'] }, (w) => {
      w.agents['c3e8f1b5'] = { ...w.agents['c3e8f1b5']!, state: 'exited', exitCode: 0 };
    });
  }

  it('marks a drifting node without escalating it', async () => {
    const { server } = await renderApp();
    const node = () => document.querySelector('[data-task-id="MAEL-40.1"]')!;
    expect(node().querySelector('[data-drift]')).toBeNull();

    stopAgent(server);
    await waitFor(() => expect(node().querySelector('[data-drift]')).not.toBeNull());
    expect(node().querySelector('[data-drift]')).toHaveAttribute('data-drift', 'finished');
    // Drift is a channel, not a state of its own: the border and the glow
    // are only for work that calls the user.
    expect(nodeState('MAEL-40.1')).toBe('stopped');
  });

  it('flags the drift in the facts, and its fix in the menu moves the task', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    stopAgent(server);
    await waitFor(() =>
      expect(document.querySelector('[data-task-id="MAEL-40.1"] [data-drift]')).not.toBeNull(),
    );
    clickNode('MAEL-40.1');

    const facts = within(within(expanded()).getByTestId('node-id-line'));
    expect(facts.getByRole('img', { name: /in-progress/ })).toHaveAttribute(
      'data-drift',
      'finished',
    );
    await user.click(within(expanded()).getByRole('button', { name: 'More actions' }));
    await user.click(menuGroup('Task').getByRole('menuitem', { name: 'Mark done' }));
    // The status it sends is the fix, not merely that it sent one: posting
    // `todo` here would send finished work back to the queue.
    await waitFor(() => {
      const posted = server.requests.find(
        (r) => r.method === 'POST' && r.path.includes('MAEL-40.1') && r.path.endsWith('/status'),
      );
      expect(posted?.body).toEqual({ status: 'done' });
    });
  });
});

describe('the task an expanded node follows', () => {
  it('says "After" the task it follows while that task is unfinished', async () => {
    const { server } = await renderApp();
    // NORT-9.1 follows NORT-9, whose build has not ended.
    clickNode('NORT-9.1');
    const after = within(expanded()).getByTestId('node-after');
    expect(after).toHaveTextContent('AfterNORT-9Migrate to Postgres 16');

    act(() => {
      server.change({ kind: 'task', ids: ['NORT-9'] }, (w) => {
        w.tasks['NORT-9'] = { ...w.tasks['NORT-9']!, status: 'merged', done: true };
      });
    });
    await waitFor(() => expect(within(expanded()).queryByTestId('node-after')).toBeNull());
  });
});

describe('a Login prompt', () => {
  it('shows on the node of its agent, and drops it when the item clears', async () => {
    const { server } = await renderApp({ scenario: 'asks' });
    clickNode('NORT-9');
    const prompt = await within(expanded()).findByTestId('login-prompt');
    expect(prompt).toHaveTextContent('ABCD-EFGH');
    act(() => {
      server.change({ kind: 'attention', ids: ['att-ask-login'] }, (w) => {
        const item = w.attention['att-ask-login']!;
        w.attention[item.id] = { ...item, clearedAt: '2026-09-01T00:05:00Z' };
      });
    });
    await waitFor(() => expect(within(expanded()).queryByTestId('login-prompt')).toBeNull());
  });
});
