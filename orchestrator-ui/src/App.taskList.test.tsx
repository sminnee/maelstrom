import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { act } from 'react';
import userEvent from '@testing-library/user-event';
import { chipCount, listChips, nodeState, tabStrip, paneItem, isShowing } from './test/appHelpers';
import { renderApp } from './test/renderApp';
import { seedWorld } from './fake/seedWorld';
import { makeAttention } from './fake/fixtures';

describe('the task list', () => {
  const goToList = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(paneItem('Tasks'));
    return screen.getByTestId('task-list');
  };
  const listRow = (taskId: string) =>
    document.querySelector(`[data-testid="task-list"] [data-task-id="${taskId}"]`)!;
  /** The listed ids, top to bottom as the list draws them. */
  const rowOrder = () =>
    within(screen.getByTestId('task-list'))
      .getAllByRole('row')
      .map((r) => r.getAttribute('data-task-id'))
      .filter(Boolean);
  const listedIds = () => rowOrder().sort();
  /** The Status trigger, in the Filter popout of the Tasks head. */
  const statusTrigger = async (user: ReturnType<typeof userEvent.setup>) => {
    const popout = document.querySelector<HTMLElement>('[role="dialog"][aria-label="Filter"]')!;
    if (popout.style.display !== 'block') {
      await user.click(screen.getByRole('button', { name: 'Filter' }));
    }
    return within(popout).getByRole('button', { name: /^Status/ });
  };
  /** Toggle statuses in the Status menu of the Filter popout, then close both. */
  const toggleStatuses = async (
    user: ReturnType<typeof userEvent.setup>,
    ...statuses: string[]
  ) => {
    await user.click(await statusTrigger(user));
    for (const status of statuses) {
      await user.click(screen.getByRole('menuitemcheckbox', { name: status }));
    }
    await user.keyboard('{Escape}');
    await user.keyboard('{Escape}');
  };
  const filterChips = () => screen.queryAllByTestId('filter-chip').map((c) => c.textContent);
  /** Switch to All, so finished tasks are listed too. */
  const showEveryStatus = (user: ReturnType<typeof userEvent.setup>) =>
    user.click(screen.getByRole('radio', { name: 'All' }));
  /** The status tag of a row: the first pill of its Status cell. */
  const statusOf = (taskId: string) =>
    listRow(taskId)?.querySelector('[data-needs-you], td:nth-child(6) span')?.firstChild
      ?.textContent;
  /** Move the ticked rows through the bulk bar's status menu. */
  const bulkStatus = async (user: ReturnType<typeof userEvent.setup>, status: string) => {
    const bar = screen.getByRole('region', { name: 'Bulk actions' });
    await user.click(within(bar).getByRole('button', { name: /Set status/ }));
    await user.click(screen.getByRole('menuitem', { name: status }));
  };
  /**
   * How each of the edit form's fields is locked: `readonly` for the ones that
   * take it, `disabled` for the selects it is not a thing on, `null` when the
   * field is free. One object, so a field that failed to lock shows up in the
   * comparison rather than needing an assertion of its own.
   */
  const locked = (editor: HTMLElement) =>
    Object.fromEntries(
      ['Title', 'Status', 'Content', 'Branch', 'Command', 'Mode', 'Priority', 'Model'].map(
        (name) => {
          const field = within(editor).getByLabelText(name);
          return [
            name,
            field.hasAttribute('readonly')
              ? 'readonly'
              : field.hasAttribute('disabled')
                ? 'disabled'
                : null,
          ];
        },
      ),
    );
  /** The open task, in its slot beside the list or in its side sheet. */
  const openItem = () => screen.queryByTestId('open-task');
  /** Open a task, which the row does from anywhere on it. */
  const openTask = async (
    user: ReturnType<typeof userEvent.setup>,
    taskId: string,
    name: string,
  ) => {
    await user.click(within(listRow(taskId) as HTMLElement).getByRole('button', { name }));
    return screen.findByRole('region', { name });
  };
  /** Open a task and press Edit, leaving its fields editable. */
  const openForEditing = async (
    user: ReturnType<typeof userEvent.setup>,
    taskId: string,
    name: string,
  ) => {
    const editor = await openTask(user, taskId, name);
    await user.click(within(editor).getByRole('button', { name: 'Edit' }));
    return editor;
  };

  it('opens on Open, built included, and All lists every task in the world', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    act(() => {
      server.change({ kind: 'task', ids: ['NORT-20'] }, (w) => {
        w.tasks['NORT-20'] = { ...w.tasks['NORT-20']!, status: 'built' };
      });
    });
    await goToList(user);
    const tasks = Object.values(server.world.tasks);
    const open = tasks.filter((t) => ['todo', 'in-progress', 'built'].includes(t.status));
    expect(open.map((t) => t.id)).toContain('NORT-20');
    expect(open.length).toBeLessThan(tasks.length);
    await waitFor(() => expect(listedIds()).toEqual(open.map((t) => t.id).sort()));
    expect(screen.getByRole('radio', { name: 'Open' })).toBeChecked();

    await showEveryStatus(user);
    expect(listedIds()).toEqual(tasks.map((t) => t.id).sort());
    expect(screen.getByRole('radio', { name: 'All' })).toBeChecked();
  });

  it('shows a Filter pick that is neither Open nor All as a chip, and the switch has no knob', async () => {
    const user = userEvent.setup();
    await renderApp();
    await goToList(user);
    expect(filterChips()).toEqual([]);

    await toggleStatuses(user, 'Built');
    expect(screen.getByRole('radio', { name: 'Open' })).not.toBeChecked();
    expect(screen.getByRole('radio', { name: 'All' })).not.toBeChecked();
    expect(filterChips()).toEqual(['Status: todo, in-progress']);

    await user.click(screen.getByRole('radio', { name: 'All' }));
    expect(filterChips()).toEqual([]);
    expect(listedIds()).toEqual(Object.keys(seedWorld().world.tasks).sort());
  });

  it('opens on the statuses the URL names, and searches without a history entry per key', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp({ url: '/tasks?status=all' });
    expect(listedIds()).toEqual(Object.keys(seedWorld().world.tasks).sort());
    expect(screen.getByRole('radio', { name: 'All' })).toBeChecked();
    await user.type(screen.getByLabelText('Search the tasks'), 'NORT');
    await waitFor(() => expect(router.state.location.search).toBe('?status=all&q=NORT'));
    expect(router.state.historyAction).toBe('REPLACE');
  });

  it('draws the worktree chip and the PR of a task, else its branch', async () => {
    await renderApp({ url: '/tasks' });
    const rotate = listRow('NORT-12') as HTMLElement;
    expect(within(rotate).getByText('delta')).toBeInTheDocument();
    expect(within(rotate).getByRole('link', { name: /118/ })).toBeInTheDocument();
    // No worktree is open on its branch: the branch stands in.
    expect(
      within(listRow('NORT-20') as HTMLElement).getByText('feat/order-search'),
    ).toBeInTheDocument();
  });

  it('puts the status and the state words in one cell, an attention item as Needs you', async () => {
    await renderApp({ url: '/tasks' });
    expect(statusOf('NORT-9')).toBe('In progress');
    // NORT-7 holds a plan review: its tag reads Needs you, and its words follow in the cell.
    const cell = listRow('NORT-7')!.querySelector<HTMLElement>('[data-needs-you]')!;
    expect(cell.firstChild).toHaveTextContent('Needs you');
    // The tag says Needs you, so the words name the wait.
    expect(within(cell).getByRole('link', { name: 'Plan review' })).toBeInTheDocument();
  });

  it('names the open wait, not an item already cleared', async () => {
    const { server } = await renderApp({ url: '/tasks' });
    const ids = [...Object.keys(server.world.attention), 'att-q'];
    server.change({ kind: 'attention', ids }, (w) => {
      const plan = Object.values(w.attention).find((a) => a.taskId === 'NORT-7')!;
      plan.clearedAt = '2026-09-01T01:00:00Z';
      w.attention['att-q'] = makeAttention({
        ...plan,
        id: 'att-q',
        kind: 'question',
        clearedAt: null,
      });
    });
    const row = () => listRow('NORT-7') as HTMLElement;
    expect(await within(row()).findByRole('link', { name: 'Question' })).toBeInTheDocument();
  });

  it('adds a task to the desk, and it is then drawn on the canvas', async () => {
    const user = userEvent.setup();
    await renderApp();
    await goToList(user);
    await showEveryStatus(user);
    expect(listRow('NORT-3')).toHaveAttribute('data-on-desk', 'false');

    await user.click(
      within(listRow('NORT-3') as HTMLElement).getByRole('switch', {
        name: 'On desk',
        checked: false,
      }),
    );
    await waitFor(() => expect(listRow('NORT-3')).toHaveAttribute('data-on-desk', 'true'));

    await user.click(paneItem('Desk'));
    expect(document.querySelector('[data-task-id="NORT-3"]')).toBeInTheDocument();
  });

  it('removes a task with no agent from the desk, and it leaves the canvas', async () => {
    const user = userEvent.setup();
    await renderApp();
    expect(document.querySelector('[data-task-id="NORT-9.1"]')).toBeInTheDocument();

    await goToList(user);
    await user.click(
      within(listRow('NORT-9.1') as HTMLElement).getByRole('switch', {
        name: 'On desk',
        checked: true,
      }),
    );
    await waitFor(() => expect(listRow('NORT-9.1')).toHaveAttribute('data-on-desk', 'false'));

    await user.click(paneItem('Desk'));
    expect(document.querySelector('[data-task-id="NORT-9.1"]')).not.toBeInTheDocument();
  });

  it('a task removed while its agent runs stays on the canvas until it stops', async () => {
    const user = userEvent.setup();
    await renderApp();

    await goToList(user);
    await user.click(
      within(listRow('NORT-9') as HTMLElement).getByRole('switch', {
        name: 'On desk',
        checked: true,
      }),
    );
    await waitFor(() => expect(listRow('NORT-9')).toHaveAttribute('data-on-desk', 'false'));
    // The toggle is the row's control, not a way into the task.
    expect(openItem()).toBeNull();

    await user.click(paneItem('Desk'));
    expect(document.querySelector('[data-task-id="NORT-9"]')).toBeInTheDocument();
  });

  it('a task moved to merged leaves the list, and the merged filter brings it back', async () => {
    const user = userEvent.setup();
    await renderApp();
    await goToList(user);

    await user.click(screen.getByRole('checkbox', { name: 'Select NORT-9' }));
    await bulkStatus(user, 'Merged');

    // The default filter hides done work, so the row goes. That is the filter
    // doing its job, not the move failing.
    await waitFor(() => expect(listRow('NORT-9')).toBeNull());
    await toggleStatuses(user, 'Merged');
    expect(listRow('NORT-9')).not.toBeNull();
    expect(statusOf('NORT-9')).toBe('Merged');
  });

  it('opens the editor seeded from the task, and saving writes the new title', async () => {
    const user = userEvent.setup();
    await renderApp();
    await goToList(user);

    // The editor fetches the task's prose, so the form follows the click.
    const editor = await openForEditing(user, 'NORT-9', 'Migrate to Postgres 16');
    const title = within(editor).getByLabelText('Title');
    expect(title).toHaveValue('Migrate to Postgres 16');
    await user.clear(title);
    await user.type(title, 'Migrate to Postgres 17');
    await user.click(within(editor).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(openItem()).toBeNull());
    await waitFor(() => expect(listRow('NORT-9')).toHaveTextContent('Migrate to Postgres 17'));
  });

  it('shows the planning level the task already names, above Advanced', async () => {
    const user = userEvent.setup();
    await renderApp();
    await goToList(user);

    // NORT-9 has an empty command under `auto`, which is the `none` level.
    const editor = await openForEditing(user, 'NORT-9', 'Migrate to Postgres 16');
    expect(within(editor).getByRole('radio', { name: 'None' })).toBeChecked();
    expect(within(editor).getByRole('radio', { name: 'High' })).not.toBeChecked();
  });

  it('shows the sensitive switch in the editor for a sensitive task with no attachment', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    // NORT-9's content holds no attachment ref.
    server.world.tasks['NORT-9']!.sensitive = true;
    await goToList(user);
    const editor = await openForEditing(user, 'NORT-9', 'Migrate to Postgres 16');
    expect(within(editor).getByRole('switch', { name: 'Sensitive attachments' })).toBeChecked();
  });

  it('shows the sensitive switch in the editor for an attachment an earlier session made', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    // The stored content holds the token, not the URL the editor shows.
    server.world.tasks['NORT-9']!.content = 'See ![shot.png]({{MAEL_TASK_DIR}}/images/b1/shot.png)';
    await goToList(user);
    const editor = await openForEditing(user, 'NORT-9', 'Migrate to Postgres 16');
    expect(within(editor).getByRole('switch', { name: 'Sensitive attachments' })).not.toBeChecked();
  });

  it("offers the project's task skills, and reads a held skill pair as the skill", async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    await goToList(user);

    // NORT-9 is a northwind task, and northwind names one task skill.
    const editor = await openForEditing(user, 'NORT-9', 'Migrate to Postgres 16');
    await user.click(within(editor).getByRole('radio', { name: 'Provision project' }));
    await user.click(within(editor).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(openItem()).toBeNull());
    const patch = server.requests.filter((r) => r.method === 'PATCH').at(-1);
    expect(patch!.body).toMatchObject({ command: 'provision-project', mode: 'normal' });
    const reopened = await openForEditing(user, 'NORT-9', 'Migrate to Postgres 16');
    expect(within(reopened).getByRole('radio', { name: 'Provision project' })).toBeChecked();
    expect(within(reopened).queryByRole('radio', { name: 'N/A' })).toBeNull();
  });

  it('writes both fields when a planning level is chosen', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    await goToList(user);

    const editor = await openForEditing(user, 'NORT-9', 'Migrate to Postgres 16');
    await user.click(within(editor).getByRole('radio', { name: 'High' }));
    await user.click(within(editor).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(openItem()).toBeNull());
    const patch = server.requests.filter((r) => r.method === 'PATCH').at(-1);
    expect(patch!.body).toMatchObject({ command: 'plan-task', mode: 'normal' });
  });

  it('shows a chip for what the task already follows, offering the rest to add', async () => {
    const user = userEvent.setup();
    await renderApp();
    await goToList(user);
    await showEveryStatus(user);

    // NORT-9.1 already follows NORT-9.
    const editor = await openForEditing(user, 'NORT-9.1', 'Watch the migration PR');
    await user.click(within(editor).getByText('Advanced'));

    expect(within(editor).getByText('Migrate to Postgres 16')).toBeInTheDocument();
    const follows = within(editor).getByRole('combobox', { name: 'Follows' });
    await user.click(follows);
    expect(within(editor).getByRole('option', { name: /Rotate auth tokens/ })).toBeInTheDocument();
    // A task cannot follow itself, and cannot offer what it already follows.
    expect(within(editor).queryByRole('option', { name: /Watch the migration PR/ })).toBeNull();
    expect(within(editor).queryByRole('option', { name: /Migrate to Postgres 16/ })).toBeNull();
    // Another project's open task is offered after this project's; a done one is not.
    const names = within(editor)
      .getAllByRole('option')
      .map((o) => o.textContent ?? '');
    const other = names.findIndex((n) => n.includes('Shape the orchestrator UI'));
    expect(other).toBeGreaterThan(names.findIndex((n) => n.includes('Rotate auth tokens')));
    expect(within(editor).queryByRole('option', { name: /Task index cache/ })).toBeNull();
  });

  it('writes the follows list when an offered task is chosen', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    await goToList(user);
    await showEveryStatus(user);

    const editor = await openForEditing(user, 'NORT-9.1', 'Watch the migration PR');
    await user.click(within(editor).getByText('Advanced'));
    await user.click(within(editor).getByRole('combobox', { name: 'Follows' }));
    await user.click(within(editor).getByRole('option', { name: /Rotate auth tokens/ }));
    await user.click(within(editor).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(openItem()).toBeNull());
    const patch = server.requests.filter((r) => r.method === 'PATCH').at(-1);
    expect(patch!.body).toMatchObject({ follows: ['NORT-9', 'NORT-12'] });
  });

  it('writes the follows list when a chip is removed', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    await goToList(user);
    await showEveryStatus(user);

    // NORT-9.1 already follows NORT-9.
    const editor = await openForEditing(user, 'NORT-9.1', 'Watch the migration PR');
    await user.click(within(editor).getByText('Advanced'));
    await user.click(within(editor).getByRole('button', { name: 'Remove Migrate to Postgres 16' }));
    await user.click(within(editor).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(openItem()).toBeNull());
    const patch = server.requests.filter((r) => r.method === 'PATCH').at(-1);
    expect(patch!.body).toMatchObject({ follows: [] });
  });

  it('leaves a task that names no model inheriting the default', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    await goToList(user);

    // `docs/guide/planning.md` asks for an unset model on execute drafts, so
    // opening one must not pin it. Saving an unrelated field sends no model.
    const editor = await openForEditing(user, 'NORT-9', 'Migrate to Postgres 16');
    await user.click(within(editor).getByText('Advanced'));
    expect(within(editor).getByLabelText('Model')).toHaveValue('');
    const title = within(editor).getByLabelText('Title');
    await user.clear(title);
    await user.type(title, 'Migrate to Postgres 17');
    await user.click(within(editor).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(openItem()).toBeNull());
    const patch = server.requests.filter((r) => r.method === 'PATCH').at(-1);
    expect(patch!.body).not.toHaveProperty('model');
  });

  it('can put a task back on the inherited default', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    server.world.tasks['NORT-9']!.model = 'opus';
    await goToList(user);

    const editor = await openForEditing(user, 'NORT-9', 'Migrate to Postgres 16');
    await user.click(within(editor).getByText('Advanced'));
    await user.selectOptions(within(editor).getByLabelText('Model'), '');
    await user.click(within(editor).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(openItem()).toBeNull());
    const patch = server.requests.filter((r) => r.method === 'PATCH').at(-1);
    expect(patch!.body).toMatchObject({ model: '' });
  });

  it('keeps a stored model the shortlist does not name', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    // The editor fetches the task itself, so seeding the stored model here
    // reaches it: this is a value written before the shortlist existed.
    server.world.tasks['NORT-9']!.model = 'claude-opus-4-1-20250805';
    await goToList(user);

    // The notebook's model field is free-form, so a value this build does not
    // list is offered rather than dropped — otherwise opening the task would
    // quietly rewrite it.
    const editor = await openForEditing(user, 'NORT-9', 'Migrate to Postgres 16');
    await user.click(within(editor).getByText('Advanced'));
    expect(within(editor).getByLabelText('Model')).toHaveValue('claude-opus-4-1-20250805');
  });

  it('keeps the advanced fields folded away until they are asked for', async () => {
    const user = userEvent.setup();
    await renderApp();
    await goToList(user);

    const editor = await openForEditing(user, 'NORT-9', 'Migrate to Postgres 16');
    expect(within(editor).queryByLabelText('Command')).not.toBeInTheDocument();
    await user.click(within(editor).getByText('Advanced'));
    expect(within(editor).getByLabelText('Command')).toBeVisible();
  });

  it('shows the task it follows while Advanced is folded', async () => {
    const user = userEvent.setup();
    await renderApp();
    await goToList(user);

    const editor = await openForEditing(user, 'NORT-9.1', 'Watch the migration PR');
    expect(listChips(editor, 'Follows')).toEqual(['Migrate to Postgres 16']);
    expect(within(editor).queryByLabelText('Priority')).toBeNull();
  });

  it('sends the fields the user changed, not those the world changed under them', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    await goToList(user);

    const editor = await openForEditing(user, 'NORT-9.1', 'Watch the migration PR');
    const title = within(editor).getByLabelText('Title');
    await user.clear(title);
    await user.type(title, 'Watch the migration PR again');
    // The world moves while the editor is open: the branch changes elsewhere.
    // NORT-9.1 has no agent, and no worktree is open on the new branch: the row shows it.
    server.change({ kind: 'task', ids: ['NORT-9.1'] }, (w) => {
      w.tasks['NORT-9.1'] = { ...w.tasks['NORT-9.1']!, branch: 'feat/db-migrate-2' };
    });
    await waitFor(() => expect(listRow('NORT-9.1')).toHaveTextContent('feat/db-migrate-2'));
    await user.click(within(editor).getByRole('button', { name: 'Save' }));

    // The title the user typed lands; the branch they never touched is not
    // overwritten with the value the editor opened on.
    await waitFor(() =>
      expect(listRow('NORT-9.1')).toHaveTextContent('Watch the migration PR again'),
    );
    expect(listRow('NORT-9.1')).toHaveTextContent('feat/db-migrate-2');
    const patch = server.requests.find((r) => r.method === 'PATCH');
    expect(patch?.body).toEqual({ title: 'Watch the migration PR again' });
  });

  it('saves a changed status through its own route, batched with the rest', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    await goToList(user);

    const editor = await openForEditing(user, 'NORT-9', 'Migrate to Postgres 16');
    const title = within(editor).getByLabelText('Title');
    await user.clear(title);
    await user.type(title, 'Migrate to Postgres 17');
    await user.selectOptions(within(editor).getByLabelText('Status'), 'todo');
    expect(within(editor).queryByTitle('Set status')).toBeNull();
    await user.click(within(editor).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(openItem()).toBeNull());
    // Status goes out on its own route, not folded into the PATCH body.
    const patch = server.requests.find((r) => r.method === 'PATCH');
    expect(patch?.body).toEqual({ title: 'Migrate to Postgres 17' });
    const statusPost = server.requests.find(
      (r) => r.method === 'POST' && r.path.endsWith('/status'),
    );
    expect(statusPost?.body).toEqual({ status: 'todo' });
    expect(server.world.tasks['NORT-9']?.status).toBe('todo');
  });

  it("says the open task's mode and priority in words, and its creation as a date and a time", async () => {
    const user = userEvent.setup();
    await renderApp();
    await goToList(user);
    const open = await openTask(user, 'NORT-9', 'Migrate to Postgres 16');
    const fact = (term: string) => within(open).getByText(term).nextElementSibling;
    expect(fact('Mode')).toHaveTextContent('Auto');
    expect(fact('Priority')).toHaveTextContent('Medium');
    expect(fact('Created')).toHaveTextContent(/\d{1,2}:\d{2}/);
  });

  it("sets the status from the open task's status tag, with no Save", async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    await goToList(user);

    const open = await openTask(user, 'NORT-9', 'Migrate to Postgres 16');
    expect(within(open).getByTitle('Set status')).toHaveTextContent('In progress');
    await user.click(within(open).getByTitle('Set status'));
    // The task's own status is listed, but picking it would change nothing.
    expect(screen.getByRole('menuitem', { name: 'In progress' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    await user.click(screen.getByRole('menuitem', { name: 'Todo' }));

    await waitFor(() => expect(server.world.tasks['NORT-9']?.status).toBe('todo'));
    const statusPosts = server.requests.filter(
      (r) => r.method === 'POST' && r.path.endsWith('/status'),
    );
    expect(statusPosts.map((r) => r.body)).toEqual([{ status: 'todo' }]);
    expect(server.requests.some((r) => r.method === 'PATCH')).toBe(false);
    expect(openItem()).not.toBeNull();
    await waitFor(() => expect(within(open).getByTitle('Set status')).toHaveTextContent('Todo'));

    // Edit starts from the status the menu set, not the one the task opened with.
    await user.click(within(open).getByRole('button', { name: 'Edit' }));
    expect(within(open).getByLabelText('Status')).toHaveValue('todo');
  });

  it('closes the editor on Escape when nothing was typed', async () => {
    const user = userEvent.setup();
    await renderApp();
    await goToList(user);
    await openForEditing(user, 'NORT-9', 'Migrate to Postgres 16');

    await user.keyboard('{Escape}');

    await waitFor(() => expect(openItem()).toBeNull());
    expect(listRow('NORT-9')).toHaveTextContent('Migrate to Postgres 16');
  });

  it('asks before it throws away typed edits, and keeps them if you say no', async () => {
    const user = userEvent.setup();
    await renderApp();
    await goToList(user);

    const title = within(
      await openForEditing(user, 'NORT-9', 'Migrate to Postgres 16'),
    ).getByLabelText('Title');
    await user.clear(title);
    await user.type(title, 'Never saved');
    await user.keyboard('{Escape}');

    // The editor stays, holding what was typed, until the discard is confirmed.
    expect(openItem()!).toBeInTheDocument();
    expect(within(openItem()!).getByLabelText('Title')).toHaveValue('Never saved');
    await user.click(screen.getByRole('button', { name: 'Keep editing' }));
    expect(openItem()!).toBeInTheDocument();

    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Discard' }));
    expect(openItem()).toBeNull();
    expect(listRow('NORT-9')).toHaveTextContent('Migrate to Postgres 16');
  });

  it('asks before a row click drops an unsaved edit, then opens that row read', async () => {
    const user = userEvent.setup();
    await renderApp();
    await goToList(user);
    const editor = await openForEditing(user, 'NORT-9', 'Migrate to Postgres 16');
    const title = within(editor).getByLabelText('Title');
    await user.clear(title);
    await user.type(title, 'Never saved');

    // The list beside the slot stays usable, so its rows go through the same guard.
    await user.click(
      within(listRow('NORT-20') as HTMLElement).getByRole('button', {
        name: 'Add a search to the orders table',
      }),
    );
    expect(within(editor).getByText('Throw away your changes?')).toBeInTheDocument();
    expect(within(editor).getByLabelText('Title')).toHaveValue('Never saved');

    await user.click(within(editor).getByRole('button', { name: 'Discard' }));
    const next = await screen.findByRole('region', { name: 'Add a search to the orders table' });
    expect(within(next).getByRole('button', { name: 'Edit' })).toBeInTheDocument();
  });

  it('keeps the open task on an Escape in the list or in its own menu', async () => {
    const user = userEvent.setup();
    await renderApp();
    await goToList(user);
    const editor = await openTask(user, 'NORT-9', 'Migrate to Postgres 16');

    // The focus is in the list's search: that Escape is the search's, not the slot's.
    await user.click(screen.getByRole('searchbox', { name: 'Search the tasks' }));
    await user.keyboard('{Escape}');
    expect(openItem()).toBe(editor);

    // A menu takes its own Escape first.
    await user.click(within(editor).getByRole('button', { name: 'More task actions' }));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(openItem()).toBe(editor);
  });

  it("links a task's state to its agent's session, and the link opens no editor", async () => {
    const user = userEvent.setup();
    await renderApp();
    await goToList(user);
    await user.click(
      within(listRow('NORT-7') as HTMLElement).getByRole('link', { name: 'Plan review' }),
    );
    expect(within(tabStrip()).getByRole('tab', { selected: true })).toHaveAccessibleName(/NORT-7/);
    expect(openItem()).toBeNull();
    // NORT-9.1 has no agent, so its state is words only: its one link is its id.
    expect(
      within(listRow('NORT-9.1') as HTMLElement)
        .getAllByRole('link')
        .map((l) => l.textContent),
    ).toEqual(['NORT-9.1']);
  });

  it('opens a task from its row in a slot beside the list, read-only', async () => {
    const user = userEvent.setup();
    await renderApp();
    await goToList(user);

    const editor = await openTask(user, 'NORT-9', 'Migrate to Postgres 16');

    // A slot, not a modal: the list stays in the page and usable.
    expect(screen.getByTestId('task-list')).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Migrate to Postgres 16' })).toBeNull();
    expect(listRow('NORT-9')).toHaveAttribute('aria-selected', 'true');
    // Read first: the fields are facts, and editing waits for Edit.
    expect(within(editor).getByText('feat/db-migrate')).toBeInTheDocument();
    expect(within(editor).queryByRole('textbox')).toBeNull();
    expect(within(editor).queryByRole('button', { name: 'Save' })).toBeNull();
    expect(within(editor).getByRole('button', { name: 'Edit' })).toBeInTheDocument();
  });

  it('names a follows id of its own project without the project', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    server.change({ kind: 'task', ids: ['NORT-7.1'] }, (w) => {
      w.tasks['NORT-7.1']!.follows = ['northwind/NORT-7', 'maelstrom/MAEL-40'];
    });
    await goToList(user);
    const editor = await openTask(user, 'NORT-7.1', 'Build the order export');
    const follows = within(editor).getByText('Follows').nextElementSibling as HTMLElement;
    expect(follows).toHaveTextContent(/^NORT-7\s*maelstrom\/MAEL-40$/);
  });

  it('reads the command a task runs before it starts', async () => {
    const user = userEvent.setup();
    await renderApp();
    await goToList(user);
    const editor = await openTask(user, 'NORT-9.1', 'Watch the migration PR');
    expect(within(editor).getByText('watch-pr')).toBeInTheDocument();
  });

  it('opens a task from another screen as a side sheet over it', async () => {
    await renderApp({ url: '/desk?edit=NORT-9' });

    const sheet = await screen.findByRole('dialog', { name: 'Migrate to Postgres 16' });
    expect(within(sheet).getByRole('button', { name: 'Edit' })).toBeInTheDocument();
    // The canvas stays under the sheet.
    expect(document.querySelector('[data-task-id="NORT-9"]')).toBeInTheDocument();
  });

  it('starts a task that can launch, and drops Start once its agent works', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    await goToList(user);

    // NORT-20 follows nothing and has no agent.
    const editor = await openTask(user, 'NORT-20', 'Add a search to the orders table');
    await user.click(within(editor).getByRole('button', { name: 'Start' }));

    await waitFor(() =>
      expect(server.requests.some((r) => r.path === '/api/tasks/NORT-20/launch')).toBe(true),
    );
    await waitFor(() => expect(within(editor).queryByRole('button', { name: 'Start' })).toBeNull());
    // A task with a working agent offers no Start.
    await user.click(
      within(listRow('NORT-9') as HTMLElement).getByRole('button', {
        name: 'Migrate to Postgres 16',
      }),
    );
    const working = await screen.findByRole('region', { name: 'Migrate to Postgres 16' });
    expect(within(working).queryByRole('button', { name: 'Start' })).toBeNull();
    // NORT-9.1 is todo with no agent, but it follows NORT-9, which is not done: no Start.
    await user.click(
      within(listRow('NORT-9.1') as HTMLElement).getByRole('button', {
        name: 'Watch the migration PR',
      }),
    );
    const blocked = await screen.findByRole('region', { name: 'Watch the migration PR' });
    expect(within(blocked).queryByRole('button', { name: 'Start' })).toBeNull();
  });

  it('pressing Edit unlocks the fields and offers Save', async () => {
    const user = userEvent.setup();
    await renderApp();
    await goToList(user);

    const editor = await openForEditing(user, 'NORT-9', 'Migrate to Postgres 16');

    await user.click(within(editor).getByText('Advanced'));
    expect(Object.values(locked(editor)).filter(Boolean)).toEqual([]);
    expect(within(editor).getByRole('radio', { name: 'None' })).toBeEnabled();
    expect(within(editor).getByRole('combobox', { name: 'Follows' })).not.toHaveAttribute(
      'readonly',
    );
    expect(within(editor).getByRole('button', { name: 'Save' })).toBeInTheDocument();
  });

  it('pages to the adjacent task in the list order, and counts its place', async () => {
    const user = userEvent.setup();
    await renderApp();
    await goToList(user);

    // NORT-9.1 is the row after NORT-9 in the order the list itself uses.
    const order = rowOrder();
    const at = order.indexOf('NORT-9');
    expect(order[at + 1]).toBe('NORT-9.1');
    let editor = await openTask(user, 'NORT-9', 'Migrate to Postgres 16');
    expect(editor).toHaveTextContent(`${at + 1} of ${order.length}`);
    await user.click(within(editor).getByRole('button', { name: 'Next task' }));
    editor = await screen.findByRole('region', { name: 'Watch the migration PR' });
    expect(editor).toHaveTextContent(`${at + 2} of ${order.length}`);

    await user.click(within(editor).getByRole('button', { name: 'Previous task' }));
    editor = await screen.findByRole('region', { name: 'Migrate to Postgres 16' });
    // Neither end of the list, so both directions stay live.
    expect(within(editor).getByRole('button', { name: 'Previous task' })).toBeEnabled();
    expect(within(editor).getByRole('button', { name: 'Next task' })).toBeEnabled();
  });

  it('opens the editor the URL names, and steps without a history entry per task', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp({ url: '/tasks?edit=NORT-9' });
    const editor = await screen.findByRole('region', { name: 'Migrate to Postgres 16' });
    await user.click(within(editor).getByRole('button', { name: 'Next task' }));
    expect(router.state.location.search).toBe('?edit=NORT-9.1');
    expect(router.state.historyAction).toBe('REPLACE');
  });

  it('puts the editor in the URL, and Back closes it', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp({ url: '/tasks' });
    await openTask(user, 'NORT-9', 'Migrate to Postgres 16');
    expect(router.state.location.search).toBe('?edit=NORT-9');
    await act(() => router.navigate(-1));
    expect(openItem()).toBeNull();
  });

  it('closes the editor by going back, so Back does not reopen it', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp({ url: '/tasks' });
    const editor = await openTask(user, 'NORT-9', 'Migrate to Postgres 16');
    await user.click(within(editor).getAllByRole('button', { name: 'Close' })[0]!);
    await waitFor(() => expect(router.state.location.search).toBe(''));
    expect(router.state.historyAction).toBe('POP');
  });

  it('closes an editor a copied link opened by replacing its entry', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp({ url: '/tasks?edit=NORT-9' });
    const editor = await screen.findByRole('region', { name: 'Migrate to Postgres 16' });
    await user.click(within(editor).getAllByRole('button', { name: 'Close' })[0]!);
    await waitFor(() => expect(router.state.location.search).toBe(''));
    expect(router.state.historyAction).toBe('REPLACE');
  });

  it("links a desk task's id to its card", async () => {
    await renderApp({ url: '/tasks' });
    expect(
      within(listRow('NORT-9') as HTMLElement).getByRole('link', { name: 'NORT-9' }),
    ).toHaveAttribute('href', '/desk/graph/task/NORT-9');
  });

  it('holds the pager back on the first row and forward on the last', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    await goToList(user);

    const ids = rowOrder();
    const titleOf = (id: string) => server.world.tasks[id]!.title;

    const openFirst = await openTask(user, ids[0]!, titleOf(ids[0]!));
    expect(within(openFirst).getByRole('button', { name: 'Previous task' })).toBeDisabled();
    expect(within(openFirst).getByRole('button', { name: 'Next task' })).toBeEnabled();
    await user.keyboard('{Escape}');

    const last = ids.at(-1)!;
    const openLast = await openTask(user, last, titleOf(last));
    expect(within(openLast).getByRole('button', { name: 'Next task' })).toBeDisabled();
    expect(within(openLast).getByRole('button', { name: 'Previous task' })).toBeEnabled();
  });

  it('asks before the pager drops an unsaved edit, and lands on the next task in edit mode', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    await goToList(user);

    const editor = await openForEditing(user, 'NORT-9', 'Migrate to Postgres 16');
    const title = within(editor).getByLabelText('Title');
    await user.clear(title);
    await user.type(title, 'Never saved');
    await user.click(within(editor).getByRole('button', { name: 'Next task' }));

    expect(within(editor).getByText('Throw away your changes?')).toBeInTheDocument();
    await user.click(within(editor).getByRole('button', { name: 'Discard' }));

    const next = await screen.findByRole('region', { name: 'Watch the migration PR' });
    expect(within(next).getByLabelText('Title')).toHaveValue('Watch the migration PR');
    // A step keeps the mode: Edit was pressed, so the next task opens in edit mode too.
    expect(within(next).getByLabelText('Title')).not.toHaveAttribute('readonly');
    expect(server.requests.some((r) => r.method === 'PATCH')).toBe(false);
  });

  /** Pick Delete in the open task's menu, then confirm it. */
  const deleteFromMenu = async (user: ReturnType<typeof userEvent.setup>, editor: HTMLElement) => {
    await user.click(within(editor).getByRole('button', { name: 'More task actions' }));
    await user.click(within(editor).getByRole('menuitem', { name: 'Delete' }));
    // The question itself, before anything is deleted.
    expect(within(editor).getByText('Delete this task?')).toBeInTheDocument();
    await user.click(within(editor).getByRole('button', { name: 'Delete it' }));
  };

  it("deletes from the open task's menu after a confirm, and closes the task", async () => {
    const user = userEvent.setup();
    await renderApp();
    await goToList(user);
    const editor = await openTask(user, 'NORT-9', 'Migrate to Postgres 16');

    await deleteFromMenu(user, editor);

    await waitFor(() => expect(openItem()).toBeNull());
    await waitFor(() => expect(listRow('NORT-9')).toBeNull());
    // The delete does not cascade: the task that follows it stays.
    expect(listRow('NORT-9.1')).not.toBeNull();
  });

  it('a delete the server refuses says why, and keeps the task open', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    // The method too: a bare path would refuse the GET that loads the task.
    server.refuse(/^DELETE \/api\/tasks\/NORT-9$/, {
      status: 400,
      code: 'invalid',
      message: 'ag1 is running on NORT-9; stop it first',
    });
    await goToList(user);
    const editor = await openTask(user, 'NORT-9', 'Migrate to Postgres 16');

    await deleteFromMenu(user, editor);

    // The reason the server gave: a refused delete is something the user has to act on.
    expect(await within(editor).findByText(/stop it first/)).toBeInTheDocument();
    expect(openItem()).toBe(editor);
    expect(listRow('NORT-9')).not.toBeNull();
  });

  describe('bulk actions', () => {
    const tick = (user: ReturnType<typeof userEvent.setup>, taskId: string) =>
      user.click(screen.getByRole('checkbox', { name: `Select ${taskId}` }));
    const bar = () => screen.getByRole('region', { name: 'Bulk actions' });
    const noBar = () => expect(screen.queryByRole('region', { name: 'Bulk actions' })).toBeNull();

    it('ticking rows shows the bar and does not open the task editor, and Clear unticks them', async () => {
      const user = userEvent.setup();
      await renderApp();
      await goToList(user);
      noBar();

      await tick(user, 'NORT-9');
      await tick(user, 'NORT-9.1');

      expect(bar()).toHaveTextContent('2 selected');
      expect(openItem()).toBeNull();
      // While a row is ticked, every row's node is its checkbox.
      expect(within(screen.getByTestId('task-list')).getByRole('table')).toHaveAttribute(
        'data-ticking',
      );

      await user.click(within(bar()).getByRole('button', { name: 'Clear' }));
      noBar();
      expect(screen.getByRole('checkbox', { name: 'Select NORT-9' })).not.toBeChecked();
      expect(screen.getByRole('checkbox', { name: 'Select NORT-9.1' })).not.toBeChecked();
    });

    it('adds the ticked rows to the desk, sending none for a row already on it', async () => {
      const user = userEvent.setup();
      const { server } = await renderApp();
      await goToList(user);
      await showEveryStatus(user);
      expect(listRow('NORT-9')).toHaveAttribute('data-on-desk', 'true');
      for (const id of ['NORT-3', 'NORT-5', 'NORT-9']) await tick(user, id);

      await user.click(within(bar()).getByRole('button', { name: 'On desk' }));

      // The bar goes once every row went through, so the run is over.
      await waitFor(noBar);
      expect(listRow('NORT-3')).toHaveAttribute('data-on-desk', 'true');
      expect(listRow('NORT-5')).toHaveAttribute('data-on-desk', 'true');
      const posts = server.requests.filter((r) => r.method === 'POST' && r.path === '/api/desk');
      expect(posts.map((r) => r.body)).toEqual([{ id: 'task:NORT-3' }, { id: 'task:NORT-5' }]);
    });

    it('removes the ticked rows from the desk, sending none for a row not on it', async () => {
      const user = userEvent.setup();
      const { server } = await renderApp();
      await goToList(user);
      await showEveryStatus(user);
      // NORT-3 is off the desk.
      for (const id of ['NORT-3', 'NORT-9.1']) await tick(user, id);

      await user.click(within(bar()).getByRole('button', { name: 'Off desk' }));

      await waitFor(noBar);
      expect(listRow('NORT-9.1')).toHaveAttribute('data-on-desk', 'false');
      const deletes = server.requests.filter((r) => r.method === 'DELETE');
      expect(deletes.map((r) => r.path)).toEqual(['/api/desk/task%3ANORT-9.1']);
    });

    it('moves the ticked rows to a status, sending none for a row already at that status', async () => {
      const user = userEvent.setup();
      const { server } = await renderApp();
      await goToList(user);
      // NORT-9 is already in progress.
      for (const id of ['NORT-9', 'NORT-9.1', 'NORT-15']) await tick(user, id);

      await bulkStatus(user, 'In progress');

      await waitFor(noBar);
      for (const id of ['NORT-9.1', 'NORT-15']) {
        await waitFor(() => expect(statusOf(id)).toBe('In progress'));
      }
      const posts = server.requests.filter(
        (r) => r.method === 'POST' && r.path.endsWith('/status'),
      );
      expect(posts.map((r) => r.path).sort()).toEqual([
        '/api/tasks/NORT-15/status',
        '/api/tasks/NORT-9.1/status',
      ]);
    });

    it('a refused row says why and stays ticked, and the rest carry on', async () => {
      const user = userEvent.setup();
      const { server } = await renderApp();
      server.refuse(/NORT-9\/status/, {
        status: 400,
        code: 'invalid',
        message: 'NORT-9 has a running agent',
      });
      await goToList(user);
      // NORT-9 goes first, so NORT-7 moving proves the run did not stop.
      for (const id of ['NORT-9', 'NORT-7']) await tick(user, id);

      await bulkStatus(user, 'Todo');

      expect(await within(bar()).findByRole('alert')).toHaveTextContent(
        '1 of 2 failed: NORT-9 has a running agent',
      );
      expect(bar()).toHaveTextContent('1 selected');
      expect(screen.getByRole('checkbox', { name: 'Select NORT-9' })).toBeChecked();
      expect(screen.getByRole('checkbox', { name: 'Select NORT-7' })).not.toBeChecked();
      await waitFor(() => expect(server.world.tasks['NORT-7']?.status).toBe('todo'));

      // A new selection is not the one that failed.
      await tick(user, 'NORT-7');
      expect(within(bar()).queryByRole('alert')).toBeNull();
    });

    it('the header box ticks every listed row, is mixed for some, and clears them', async () => {
      const user = userEvent.setup();
      await renderApp();
      await goToList(user);
      const all = screen.getByRole('checkbox', { name: 'Select all' });
      const live = Object.values(seedWorld().world.tasks).filter((t) =>
        ['todo', 'in-progress', 'built'].includes(t.status),
      );

      await tick(user, 'NORT-9');
      expect(all).toBePartiallyChecked();

      await user.click(all);
      expect(bar()).toHaveTextContent(`${live.length} selected`);
      expect(all).toBeChecked();
      // A hidden row is not ticked with the rest.
      await toggleStatuses(user, 'Merged');
      expect(screen.getByRole('checkbox', { name: 'Select NORT-3' })).not.toBeChecked();

      await user.click(all);
      await user.click(all);
      noBar();
    });

    it('a ticked row that leaves the filter leaves the selection', async () => {
      const user = userEvent.setup();
      const { server } = await renderApp();
      await goToList(user);
      await tick(user, 'NORT-9');

      // Moved elsewhere, not by the bar, so only the filter drops it.
      act(() => {
        server.change({ kind: 'task', ids: ['NORT-9'] }, (w) => {
          w.tasks['NORT-9'] = { ...w.tasks['NORT-9']!, status: 'merged' };
        });
      });

      await waitFor(() => expect(listRow('NORT-9')).toBeNull());
      noBar();
      await toggleStatuses(user, 'Merged');
      expect(screen.getByRole('checkbox', { name: 'Select NORT-9' })).not.toBeChecked();
    });
  });

  it('the attention chip drops a task taken off desk with no live agent', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    expect(chipCount()).toBe(3);
    // NORT-7's agent ends cleanly with its plan review still open. The node
    // stays orange while the desk holds it.
    act(() => {
      server.change({ kind: 'agent', ids: ['a1f3c9e2'] }, (w) => {
        w.agents['a1f3c9e2'] = { ...w.agents['a1f3c9e2']!, state: 'exited', exitCode: 0 };
      });
    });
    await waitFor(() => expect(nodeState('NORT-7')).toBe('needs-attention'));
    expect(chipCount()).toBe(3);

    await goToList(user);
    for (const r of Array.from(
      document.querySelectorAll('[data-testid="task-list"] [data-on-desk="true"]'),
    )) {
      await user.click(
        within(r as HTMLElement).getByRole('switch', { name: 'On desk', checked: true }),
      );
    }
    await waitFor(() => expect(document.querySelectorAll('[data-on-desk="true"]')).toHaveLength(0));
    // The two live agents still draw their nodes; NORT-7 has none.
    await waitFor(() => expect(chipCount()).toBe(2));
  });

  it('the attention chip returns to the canvas and expands the node', async () => {
    const user = userEvent.setup();
    await renderApp();
    await goToList(user);
    expect(screen.queryByTestId('task-node')).not.toBeInTheDocument();

    await user.click(screen.getByTestId('attention-chip'));
    expect(isShowing('Desk')).toBe(true);
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });
});
