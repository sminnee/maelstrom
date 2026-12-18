import { listChips, openFilter, paneItem } from './test/appHelpers';
import { describe, expect, it } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Agent } from './protocol/entities';
import type { FakeServer } from './fake/fakeServer';
import { renderApp } from './test/renderApp';
import { retainedKey } from './ui/retained';

describe('new work', () => {
  /** Open the form from the top bar and return its dialog. */
  async function openNewWork(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole('button', { name: 'New' }));
    return screen.getByRole('dialog', { name: 'New work' });
  }

  /** Attach `shot.png` on the New work form, and wait for its ref in the prose. */
  async function attachPng(user: ReturnType<typeof userEvent.setup>, form: HTMLElement) {
    const png = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'shot.png', {
      type: 'image/png',
    });
    await user.upload(within(form).getByLabelText('Attach file', { selector: 'input' }), png);
    const prose = within(form).getByLabelText('What needs doing?') as HTMLTextAreaElement;
    await waitFor(() => expect(prose.value).toContain('![shot.png]('));
  }

  /**
   * The agent this run started, not one the seeded world already held.
   * The fake host mints a started agent's id with a `new` prefix, and the
   * seed has free agents of its own — so "the agent with no task" would
   * find one of those and pass whatever the form sent.
   */
  function startedAgent(server: FakeServer): Agent {
    const started = Object.values(server.world.agents).filter((a) => a.id.startsWith('new'));
    expect(started).toHaveLength(1);
    return started[0]!;
  }

  it('is reachable from the top bar in both views', async () => {
    const user = userEvent.setup();
    await renderApp();
    expect(screen.getByRole('button', { name: 'New' })).toBeVisible();
    await user.click(paneItem('Tasks'));
    expect(screen.getByRole('button', { name: 'New' })).toBeVisible();
  });

  it('opens on the form when the URL says so, and Back closes it', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp({ url: '/desk?new=1' });
    expect(screen.getByRole('dialog', { name: 'New work' })).toBeInTheDocument();
    await user.click(
      within(screen.getByRole('dialog', { name: 'New work' })).getByRole('button', {
        name: 'Close',
      }),
    );
    expect(router.state.location.search).toBe('');
    await openNewWork(user);
    expect(router.state.location.search).toBe('?new=1');
    await act(() => router.navigate(-1));
    expect(screen.queryByRole('dialog', { name: 'New work' })).toBeNull();
  });

  it('dismisses the combo box on Escape without closing the dialog', async () => {
    const user = userEvent.setup();
    await renderApp();
    const form = await openNewWork(user);
    await user.click(within(form).getByRole('button', { name: 'Free agent' }));
    await user.click(within(form).getByLabelText('Branch'));
    expect(await screen.findByRole('listbox')).toBeInTheDocument();

    await user.keyboard('{Escape}');
    // One press dismisses the offer. A second is what closes the dialog --
    // otherwise the press throws away everything typed so far.
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(screen.getByRole('dialog', { name: 'New work' })).toBeInTheDocument();
  });

  /** The task this run wrote: the fake mints new ids with a `NEW-` segment. */
  function createdTask(server: FakeServer) {
    const written = Object.values(server.world.tasks).filter((t) => t.id.includes('/NEW-'));
    expect(written).toHaveLength(1);
    return written[0]!;
  }

  /** The created task once `check` holds of it: its operation runs on after the dialog closes. */
  const createdOnceItHas = (
    server: FakeServer,
    check: (t: ReturnType<typeof createdTask>) => void,
  ) =>
    waitFor(() => {
      const task = createdTask(server);
      check(task);
      return task;
    });

  it('offers the Linear kind only for a project that names a Linear team', async () => {
    const user = userEvent.setup();
    await renderApp();
    const form = await openNewWork(user);
    await user.click(within(form).getByRole('radio', { name: 'maelstrom' }));
    expect(within(form).getByRole('button', { name: 'Linear' })).toBeInTheDocument();
    // `riverbend` sets no team, so planning a Linear issue is not on offer. It
    // has nothing on the canvas either, so it is reached behind Other.
    await user.click(within(form).getByRole('radio', { name: 'Other' }));
    await user.selectOptions(within(form).getByLabelText('Other project'), 'riverbend');
    expect(within(form).queryByRole('button', { name: 'Linear' })).toBeNull();
  });

  it('falls back to a task when the chosen project drops the Linear kind', async () => {
    const user = userEvent.setup();
    await renderApp();
    const form = await openNewWork(user);
    await user.click(within(form).getByRole('radio', { name: 'maelstrom' }));
    await user.click(within(form).getByRole('button', { name: 'Linear' }));
    await user.click(within(form).getByRole('radio', { name: 'Other' }));
    await user.selectOptions(within(form).getByLabelText('Other project'), 'riverbend');
    // The kind it was on is gone, so the form must land somewhere legal.
    expect(within(form).getByRole('button', { name: 'Task' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('offers the cycle by issue id, showing each title to choose by', async () => {
    const user = userEvent.setup();
    await renderApp();
    const form = await openNewWork(user);
    await user.click(within(form).getByRole('radio', { name: 'maelstrom' }));
    await user.click(within(form).getByRole('button', { name: 'Linear' }));

    const issue = await within(form).findByLabelText('Issue');
    await user.click(issue);
    const rows = within(await screen.findByRole('listbox')).getAllByRole('option');
    expect(rows.map((r) => r.textContent)).toEqual([
      'MAEL-70Add a Linear kind to the new panel',
      'MAEL-71Retire the Linear integration',
    ]);
  });

  it('plans the chosen issue, writing the task `mael linear plan` writes', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    const form = await openNewWork(user);
    await user.click(within(form).getByRole('radio', { name: 'maelstrom' }));
    await user.click(within(form).getByRole('button', { name: 'Linear' }));
    await user.click(await within(form).findByLabelText('Issue'));
    await user.click(await screen.findByRole('option', { name: /Add a Linear kind/ }));
    await user.click(within(form).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New work' })).toBeNull());
    // The task is written by the plan's operation, after the dialog has closed.
    const planned = await waitFor(() => createdTask(server));
    expect(planned.title).toBe('Plan MAEL-70');
    expect(planned.command).toBe('plan-task');
    expect(planned.parent).toBe('linear.MAEL-70');
    expect(planned.status).toBe('todo');
    expect(server.world.desk[`task:${planned.id}`]).toBeDefined();
  });

  it('plans the issue at the planning level chosen, High at the start', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    const form = await openNewWork(user);
    await user.click(within(form).getByRole('radio', { name: 'maelstrom' }));
    await user.click(within(form).getByRole('button', { name: 'Linear' }));
    const planning = within(form).getByRole('group', { name: 'Planning' });
    expect(within(planning).getByRole('radio', { name: 'High' })).toBeChecked();
    await user.click(within(planning).getByRole('radio', { name: 'Regular' }));
    await user.click(await within(form).findByLabelText('Issue'));
    await user.click(await screen.findByRole('option', { name: /Add a Linear kind/ }));
    await user.click(within(form).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New work' })).toBeNull());
    const planned = await waitFor(() => createdTask(server));
    expect(planned).toMatchObject({ command: '', mode: 'plan', parent: 'linear.MAEL-70' });
  });

  it('starts the planning session when Start is pressed instead', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    const form = await openNewWork(user);
    await user.click(within(form).getByRole('radio', { name: 'maelstrom' }));
    await user.click(within(form).getByRole('button', { name: 'Linear' }));
    await user.click(await within(form).findByLabelText('Issue'));
    await user.click(await screen.findByRole('option', { name: /Add a Linear kind/ }));
    await user.click(within(form).getByRole('button', { name: 'Start' }));

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New work' })).toBeNull());
    const planned = await createdOnceItHas(server, (t) => expect(t.status).toBe('in-progress'));
    await waitFor(() =>
      expect(Object.values(server.world.agents).some((a) => a.taskId === planned.id)).toBe(true),
    );
  });

  it('forgets the chosen issue when the project changes', async () => {
    const user = userEvent.setup();
    await renderApp();
    // Both seeded projects name a Linear team, so the kind survives the switch
    // and a stale issue would be submitted against a project it does not
    // belong to.
    const form = await openNewWork(user);
    await user.click(within(form).getByRole('radio', { name: 'maelstrom' }));
    await user.click(within(form).getByRole('button', { name: 'Linear' }));
    await user.click(await within(form).findByLabelText('Issue'));
    await user.click(await screen.findByRole('option', { name: /Add a Linear kind/ }));
    expect(within(form).getByLabelText('Issue')).toHaveValue('MAEL-70');

    await user.click(within(form).getByRole('radio', { name: 'northwind' }));
    // MAEL-70 is not northwind's to plan, so the field must not carry it over.
    expect(within(form).getByLabelText('Issue')).toHaveValue('');
    expect(within(form).getByRole('button', { name: 'Save' })).toBeDisabled();
  });

  it('holds Save and Start back until an issue is chosen', async () => {
    const user = userEvent.setup();
    await renderApp();
    const form = await openNewWork(user);
    await user.click(within(form).getByRole('radio', { name: 'maelstrom' }));
    await user.click(within(form).getByRole('button', { name: 'Linear' }));
    expect(within(form).getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(within(form).getByRole('button', { name: 'Start' })).toBeDisabled();
    // The prose field belongs to the other kinds: the brief comes from Linear.
    expect(within(form).queryByLabelText('What needs doing?')).toBeNull();
  });

  it('holds Save back until the draft has something in it', async () => {
    const user = userEvent.setup();
    await renderApp();
    const form = await openNewWork(user);
    // One step, so the prose gates the submit itself rather than a Next.
    expect(within(form).queryByRole('button', { name: 'Next' })).toBeNull();
    expect(within(form).getByRole('button', { name: 'Save' })).toBeDisabled();
    await user.type(within(form).getByLabelText('What needs doing?'), 'The export drops a row');
    expect(within(form).getByRole('button', { name: 'Save' })).toBeEnabled();
  });

  it('reaches Save on the prose alone, closing at once while the server names the task', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    const form = await openNewWork(user);
    await user.click(within(form).getByRole('radio', { name: 'northwind' }));
    await user.type(
      within(form).getByLabelText('What needs doing?'),
      'The export drops a row\nOn every page.',
    );
    // Slow enough to see the node hatched while it is named.
    server.stepMs = 400;
    // No Suggest pressed and nothing else typed: the prose is the whole input.
    await user.click(within(form).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New work' })).toBeNull());
    // The empty names go to the server as they are: it names them.
    expect(server.requests.some((r) => r.path === '/api/tasks/infer')).toBe(false);
    const sent = server.requests.find((r) => r.method === 'POST' && r.path === '/api/tasks');
    expect(sent?.body).toMatchObject({ title: '', branch: '' });
    const { id } = createdTask(server);
    await waitFor(() =>
      expect(document.querySelector(`[data-task-id="${id}"] [data-operation]`)).toHaveAttribute(
        'data-operation',
        'running',
      ),
    );
    // The prose's first line stands in while the operation names it.
    expect(document.querySelector(`[data-task-id="${id}"]`)).toHaveTextContent(
      'The export drops a row',
    );
    server.stepMs = 1;
    // The fake names a draft by its first line: these are its answers.
    const created = await createdOnceItHas(server, (t) =>
      expect(t.branch).toBe('feat/the-export-drops-a'),
    );
    expect(created.title).toBe('The export drops a row');
    // The prose becomes the content verbatim; naming never rewrites it.
    expect(created.content).toBe('The export drops a row\nOn every page.');
    expect(created.status).toBe('todo');
    // Saved work joins the desk, so what was just ordered is on the canvas.
    expect(server.world.desk[`task:${created.id}`]).toBeDefined();
  });

  it('fills the title and branch from the draft when Suggest is pressed, leaving the planning level', async () => {
    const user = userEvent.setup();
    await renderApp();
    const form = await openNewWork(user);
    await user.type(within(form).getByLabelText('What needs doing?'), 'The export drops a row');
    // Empty until asked: Save names an empty branch itself, so Suggest is for
    // seeing the names first.
    expect(within(form).getByLabelText('Branch')).toHaveValue('');
    await user.click(within(form).getByRole('button', { name: 'Suggest' }));

    // The value comes from the server, so this pins that a branch was filled in
    // without the user typing one — not the fake's own slug.
    await waitFor(() =>
      expect((within(form).getByLabelText('Branch') as HTMLInputElement).value).toMatch(
        /^feat\/.+/,
      ),
    );
    expect(within(form).getByLabelText('Title')).toHaveValue('The export drops a row');
    // The fake infers `mode: 'auto'`, which is not Regular's, so this fails if
    // Suggest writes it.
    expect(within(form).getByRole('radio', { name: 'Regular' })).toBeChecked();
  });

  it('fills a free agent branch from the draft when Suggest is pressed, leaving its mode', async () => {
    const user = userEvent.setup();
    await renderApp();
    const form = await openNewWork(user);
    await user.click(within(form).getByRole('button', { name: 'Free agent' }));
    await user.type(within(form).getByLabelText('What needs doing?'), 'Read the logs');
    await user.click(within(form).getByRole('button', { name: 'Suggest' }));

    await waitFor(() =>
      expect((within(form).getByLabelText('Branch') as HTMLInputElement).value).toMatch(
        /^feat\/.+/,
      ),
    );
    // The fake infers `mode: 'auto'`, so this fails if Suggest writes it.
    expect(within(form).getByLabelText('Mode')).toHaveValue('plan');
  });

  it('shows the wait on the Suggest button itself, not beside the footer buttons', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    const form = await openNewWork(user);
    await user.type(within(form).getByLabelText('What needs doing?'), 'The export drops a row');
    // Inference is a network call, so the button that started it is where the
    // wait belongs.
    server.hold();
    await user.click(within(form).getByRole('button', { name: 'Suggest' }));

    const suggest = await waitFor(() => {
      const button = within(form).getByRole('button', { name: /Suggest/ });
      expect(button).toHaveAttribute('aria-busy', 'true');
      return button;
    });
    expect(within(suggest).getByTestId('spinner')).toBeInTheDocument();
    // One wait on screen, on the control that owns it.
    expect(within(form).getAllByTestId('spinner')).toHaveLength(1);

    server.release();
    await waitFor(() => expect(suggest).not.toHaveAttribute('aria-busy'));
  });

  it("shows a submit's naming wait beside the footer buttons, not on Suggest", async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    const form = await openNewWork(user);
    await user.type(within(form).getByLabelText('What needs doing?'), 'The export drops a row');
    server.hold();
    await user.click(within(form).getByRole('button', { name: 'Save' }));

    // The naming is held, so this wait is its wait: no create can run before it.
    // The footer's spinner, not one inside a button.
    await waitFor(() =>
      expect(
        within(form)
          .getAllByTestId('spinner')
          .some((sp) => !sp.closest('button')),
      ).toBe(true),
    );
    const suggest = within(form).getByRole('button', { name: /Suggest/ });
    expect(suggest).not.toHaveAttribute('aria-busy');
    expect(within(suggest).queryByTestId('spinner')).toBeNull();

    server.release();
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New work' })).toBeNull());
  });

  it('shows Title above the prose field, matching the task editor', async () => {
    const user = userEvent.setup();
    await renderApp();
    const form = await openNewWork(user);
    const title = within(form).getByLabelText('Title');
    const prose = within(form).getByLabelText('What needs doing?');
    // DOCUMENT_POSITION_FOLLOWING on `prose` means `title` comes first.
    expect(title.compareDocumentPosition(prose) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('lets every field the form named stay editable', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    const form = await openNewWork(user);
    await user.type(within(form).getByLabelText('What needs doing?'), 'The export drops a row');
    const title = within(form).getByLabelText('Title');
    await user.clear(title);
    await user.type(title, 'Fix the export');
    await user.click(within(form).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New work' })).toBeNull());
    // The typed title wins; only the branch, left empty, is inferred.
    const created = await createdOnceItHas(server, (t) =>
      expect(t.branch).toBe('feat/the-export-drops-a'),
    );
    expect(created.title).toBe('Fix the export');
  });

  it('marks the task sensitive when the switch is on', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    const form = await openNewWork(user);
    await user.type(within(form).getByLabelText('What needs doing?'), 'Read the export');
    await attachPng(user, form);
    await user.click(within(form).getByRole('switch', { name: 'Sensitive attachments' }));
    await user.click(within(form).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New work' })).toBeNull());
    const create = server.requests.find((r) => r.method === 'POST' && r.path === '/api/tasks');
    expect(create?.body).toMatchObject({ sensitive: true });
  });

  it('shows the sensitive switch only once the task has an attachment', async () => {
    const user = userEvent.setup();
    await renderApp();
    const form = await openNewWork(user);
    await user.type(within(form).getByLabelText('What needs doing?'), 'Read the export');
    expect(within(form).queryByRole('switch', { name: 'Sensitive attachments' })).toBeNull();

    await attachPng(user, form);
    expect(within(form).getByRole('switch', { name: 'Sensitive attachments' })).toBeDefined();

    await user.click(within(form).getByRole('button', { name: 'Remove shot.png' }));
    expect(within(form).queryByRole('switch', { name: 'Sensitive attachments' })).toBeNull();
  });

  it('starts the task it creates when Start is pressed instead', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    const form = await openNewWork(user);
    await user.type(within(form).getByLabelText('What needs doing?'), 'The export drops a row');
    await user.click(within(form).getByRole('button', { name: 'Start' }));

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New work' })).toBeNull());
    const created = await createdOnceItHas(server, (t) => expect(t.status).toBe('in-progress'));
    await waitFor(() =>
      expect(Object.values(server.world.agents).some((a) => a.taskId === created.id)).toBe(true),
    );
  });

  it('starts a free agent on a branch, writing no task at all', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    const before = Object.keys(server.world.tasks).length;
    const form = await openNewWork(user);
    await user.click(within(form).getByRole('radio', { name: 'northwind' }));
    await user.click(within(form).getByRole('button', { name: 'Free agent' }));
    await user.type(within(form).getByLabelText('Branch'), 'feat/orders');
    await user.type(within(form).getByLabelText('What needs doing?'), 'Read the logs');
    await user.click(within(form).getByRole('button', { name: 'Start' }));

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New work' })).toBeNull());
    const free = await waitFor(() => startedAgent(server));
    // No task was written: a free agent is work with no notebook entry.
    expect(Object.keys(server.world.tasks)).toHaveLength(before);
    expect(free.taskId).toBe('');
    expect(server.world.desk[`agent:${free.id}`]).toBeDefined();
    // Unchosen, a free agent runs the same defaults a new task does.
    expect(free.permissionMode).toBe('plan');
    expect(free.model).toBe('claude:opus');
  });

  it('draws an opening node while a free agent starts, then the agent in its place', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    const form = await openNewWork(user);
    await user.click(within(form).getByRole('radio', { name: 'northwind' }));
    await user.click(within(form).getByRole('button', { name: 'Free agent' }));
    await user.type(within(form).getByLabelText('Branch'), 'feat/orders');
    await user.type(within(form).getByLabelText('What needs doing?'), 'Read the logs');
    server.stepMs = 300;
    await user.click(within(form).getByRole('button', { name: 'Start' }));

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New work' })).toBeNull());
    const opening = () => document.querySelector('[data-task-id^="op:"]');
    await waitFor(() =>
      expect(opening()?.querySelector('[data-operation]')).toHaveAttribute(
        'data-operation',
        'running',
      ),
    );
    expect(opening()).toHaveTextContent('Starting an agent on feat/orders');
    server.stepMs = 1;
    const free = await waitFor(() => startedAgent(server));
    await waitFor(() => expect(opening()).toBeNull());
    expect(document.querySelector(`[data-task-id="${free.id}"]`)).toBeInTheDocument();
  });

  it('starts a free agent with no branch typed, leaving the server to name it', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    const form = await openNewWork(user);
    await user.click(within(form).getByRole('radio', { name: 'northwind' }));
    await user.click(within(form).getByRole('button', { name: 'Free agent' }));
    await user.type(within(form).getByLabelText('What needs doing?'), 'Read the logs');
    const startButton = within(form).getByRole('button', { name: 'Start' });
    expect(startButton).toBeEnabled();
    await user.click(startButton);

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New work' })).toBeNull());
    const started = server.requests.find((r) => r.path === '/api/agents' && r.method === 'POST');
    expect(started?.body).toMatchObject({ branch: '' });
    expect(server.requests.some((r) => r.path === '/api/tasks/infer')).toBe(false);
  });

  it("starts an investigation on the _main worktree's branch, in auto or normal only", async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    // Not `main`, so the placeholder can only come from the `_main` lookup.
    server.world.worktrees['_main']!.branch = 'trunk';
    server.change({ kind: 'worktree', ids: ['_main'] });
    const form = await openNewWork(user);
    await user.click(within(form).getByRole('radio', { name: 'maelstrom' }));
    await user.click(within(form).getByRole('button', { name: 'Investigation' }));
    // No branch typed: the main branch is the default, and nothing is named.
    await waitFor(() =>
      expect(within(form).getByLabelText('Branch')).toHaveAttribute('placeholder', 'trunk'),
    );
    expect(within(form).queryByRole('button', { name: 'Suggest' })).toBeNull();
    const mode = within(form).getByLabelText('Mode');
    expect(
      within(mode)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['auto', 'normal']);
    expect(mode).toHaveValue('auto');
    expect(within(form).queryByLabelText('Execute Model')).toBeNull();
    await user.type(within(form).getByLabelText('What needs doing?'), 'Why is the export slow?');
    await user.click(within(form).getByRole('button', { name: 'Start' }));

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New work' })).toBeNull());
    expect(server.requests.some((r) => r.path === '/api/tasks/infer')).toBe(false);
    const started = server.requests.find((r) => r.path === '/api/agents' && r.method === 'POST');
    expect(started?.body).toMatchObject({ branch: 'trunk', mode: 'auto', investigate: true });
    expect(started?.body).not.toHaveProperty('executeModel');
  });

  it('starts a free agent under the mode and model the form chose', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    const form = await openNewWork(user);
    await user.click(within(form).getByRole('radio', { name: 'northwind' }));
    await user.click(within(form).getByRole('button', { name: 'Free agent' }));
    await user.type(within(form).getByLabelText('Branch'), 'feat/orders');
    await user.type(within(form).getByLabelText('What needs doing?'), 'Read the logs');
    await user.selectOptions(within(form).getByLabelText('Mode'), 'auto');
    await user.selectOptions(within(form).getByLabelText('Model'), 'claude:fable');
    // The fake host validates `executeModel` the way `validate.py` does but,
    // like the model, never echoes it back on the started `Agent` — it is a
    // fire-once launch parameter, not part of the agent's own wire entity.
    await user.selectOptions(within(form).getByLabelText('Execute Model'), 'claude:sonnet');
    await user.click(within(form).getByRole('button', { name: 'Start' }));

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New work' })).toBeNull());
    const free = await waitFor(() => startedAgent(server));
    expect(free.permissionMode).toBe('auto');
    expect(free.model).toBe('claude:fable');
  });

  it('shows a refused start rather than closing on it, and still holds it once closed', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    server.refuse(/api\/agents$/, { status: 400, code: 'invalid', message: 'No such branch' });
    const form = await openNewWork(user);
    await user.click(within(form).getByRole('button', { name: 'Free agent' }));
    await user.type(within(form).getByLabelText('Branch'), 'feat/nope');
    await user.type(within(form).getByLabelText('What needs doing?'), 'Read the logs');
    await user.click(within(form).getByRole('button', { name: 'Start' }));

    expect(await within(form).findByTestId('new-work-error')).toHaveTextContent('No such branch');
    // The form stays, holding what was typed.
    expect(screen.getByRole('dialog', { name: 'New work' })).toBeVisible();

    // A refusal is not a submit, so closing on one loses nothing either.
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New work' })).toBeNull());
    const reopened = await openNewWork(user);
    expect(within(reopened).getByLabelText('What needs doing?')).toHaveValue('Read the logs');
  });

  it.each(['Escape', 'Cancel'] as const)(
    'holds the prose across a close by %s, so it is not a discard',
    async (how) => {
      const user = userEvent.setup();
      await renderApp();
      const form = await openNewWork(user);
      await user.type(
        within(form).getByLabelText('What needs doing?'),
        'The CSV export drops the last row',
      );
      if (how === 'Escape') await user.keyboard('{Escape}');
      else await user.click(within(form).getByRole('button', { name: 'Close' }));
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New work' })).toBeNull());

      const reopened = await openNewWork(user);
      expect(within(reopened).getByLabelText('What needs doing?')).toHaveValue(
        'The CSV export drops the last row',
      );
    },
  );

  it('holds an attachment with its bucket, so removing it still empties the text', async () => {
    // The test that fails if `attached` or `bucket` is dropped from what is
    // held. `withoutRef` matches on a ref that embeds the bucket, so a
    // re-minted one makes Remove a silent no-op: the thumbnail goes and the ref
    // stays, leaving the agent a link to an image it was never sent.
    const user = userEvent.setup();
    await renderApp();
    const form = await openNewWork(user);
    await attachPng(user, form);

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New work' })).toBeNull());
    const reopened = await openNewWork(user);

    // The strip still offers it, so the attachment came back and not just its text.
    const remove = within(reopened).getByRole('button', { name: 'Remove shot.png' });
    await user.click(remove);
    expect(within(reopened).getByLabelText('What needs doing?')).toHaveValue('');
  });

  it('holds nothing once the work is saved', async () => {
    const user = userEvent.setup();
    await renderApp();
    const form = await openNewWork(user);
    await user.type(within(form).getByLabelText('What needs doing?'), 'The export drops a row');
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New work' })).toBeNull());

    // Closed is not submitted, and submitted is not held: the prose became a
    // task, so reopening starts clean.
    const reopened = await openNewWork(user);
    expect(within(reopened).getByLabelText('What needs doing?')).toHaveValue('');
  });

  it('empties the field on Clear, and holds nothing after it', async () => {
    const user = userEvent.setup();
    await renderApp();
    const form = await openNewWork(user);
    await user.type(within(form).getByLabelText('What needs doing?'), 'Never mind');
    await user.click(within(form).getByRole('button', { name: 'Clear' }));
    expect(within(form).getByLabelText('What needs doing?')).toHaveValue('');

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New work' })).toBeNull());
    const reopened = await openNewWork(user);
    expect(within(reopened).getByLabelText('What needs doing?')).toHaveValue('');
  });

  it('drops a held project the world no longer has', async () => {
    const user = userEvent.setup();
    await renderApp();
    // A project chosen under a world that offered it, held past its removal.
    // Through the key table, so a version bump moves this with the code rather
    // than leaving the test writing a key nothing reads and still passing.
    localStorage.setItem(
      retainedKey.newWork(),
      JSON.stringify({ project: 'gone-away', draft: 'Fix the header' }),
    );
    const form = await openNewWork(user);
    // The prose is held, but the dead project must not be: `chosen` falls back
    // to the *first* project, so a stale name would silently write the work
    // against whichever one that is.
    expect(within(form).getByLabelText('What needs doing?')).toHaveValue('Fix the header');
    expect(within(form).queryByRole('radio', { name: 'gone-away' })).toBeNull();
    // Something legal is chosen instead, rather than nothing at all.
    const chosen = within(form)
      .getAllByRole('radio')
      .filter((r) => (r as HTMLInputElement).checked)
      .map((r) => (r as HTMLInputElement).value);
    expect(chosen).toContain('maelstrom');
  });

  describe('the filter defaults', () => {
    /** Hold `held` as the form's draft, then open the form from **New**. */
    async function openOn(url: string, held: object, scenario?: 'comms') {
      const user = userEvent.setup();
      const app = await renderApp({ url, ...(scenario ? { scenario } : {}) });
      localStorage.setItem(retainedKey.newWork(), JSON.stringify(held));
      return { user, server: app.server, form: await openNewWork(user) };
    }

    /** Type prose, Save, and return the task the form wrote. */
    async function save(
      user: ReturnType<typeof userEvent.setup>,
      form: HTMLElement,
      server: FakeServer,
    ) {
      await user.type(within(form).getByLabelText('What needs doing?'), 'Fix the header');
      await user.click(within(form).getByRole('button', { name: 'Save' }));
      return waitFor(() => createdTask(server));
    }

    it('sets the project over the held one, and keeps the held kind', async () => {
      const { form } = await openOn('/desk?project=northwind', {
        project: 'maelstrom',
        kind: 'agent',
      });
      expect(within(form).getByRole('radio', { name: 'northwind' })).toBeChecked();
      expect(within(form).getByRole('button', { name: 'Free agent' })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
    });

    it('sets the branch a Branch filter names', async () => {
      const { user, server, form } = await openOn(
        '/desk?project=maelstrom&branch=maelstrom/feat/orchestrator-ui',
        {},
      );
      expect((await save(user, form, server)).branch).toBe('feat/orchestrator-ui');
    });

    it("drops a held branch when the filter moves the project: it was the other project's", async () => {
      const { user, server, form } = await openOn('/desk?project=northwind', {
        project: 'maelstrom',
        branch: 'feat/x',
      });
      expect(within(form).getByLabelText('Branch')).toHaveValue('');
      const sent = await save(user, form, server);
      expect(sent.id).toMatch(/^northwind\//);
      expect(sent.branch).not.toBe('feat/x');
    });

    it('links the comm a Comm filter names', async () => {
      const { user, server, form } = await openOn('/desk?comm=c2', {}, 'comms');
      expect(within(form).getByTestId('new-work-comms')).toHaveTextContent('c2');
      expect((await save(user, form, server)).comms).toEqual(['c2']);
    });

    it('adds the filter comm to a held one, and keeps the held prose', async () => {
      const { form } = await openOn(
        '/desk?comm=c2',
        { draft: 'Tell sales', comms: ['c1'] },
        'comms',
      );
      expect(within(form).getByLabelText('What needs doing?')).toHaveValue('Tell sales');
      const linked = within(form).getByTestId('new-work-comms');
      expect(linked).toHaveTextContent('c1');
      expect(linked).toHaveTextContent('c2');
    });

    it('links a held comm once when the filter names it too', async () => {
      const { form } = await openOn('/desk?comm=c2', { comms: ['c2'] }, 'comms');
      expect(
        within(within(form).getByTestId('new-work-comms')).getAllByRole('listitem'),
      ).toHaveLength(1);
    });
  });

  describe('the project radios', () => {
    it('offers a radio per project in the canvas view, and several when several are drawn', async () => {
      const user = userEvent.setup();
      await renderApp();
      const form = await openNewWork(user);
      // The seed draws work in two of its three projects, so both are offered
      // and the one with nothing drawn is not.
      expect(within(form).getByRole('radio', { name: 'maelstrom' })).toBeInTheDocument();
      expect(within(form).getByRole('radio', { name: 'northwind' })).toBeInTheDocument();
      expect(within(form).queryByRole('radio', { name: 'riverbend' })).toBeNull();
    });

    it('selects the one project in view, so the common case is no click at all', async () => {
      const user = userEvent.setup();
      await renderApp();
      // Through the filter bar rather than a reseed: the radios follow the
      // canvas, so narrowing it is what expresses "one project in view".
      await user.selectOptions((await openFilter(user)).getByLabelText('Project'), 'maelstrom');
      const form = await openNewWork(user);

      expect(within(form).getByRole('radio', { name: 'maelstrom' })).toBeChecked();
      expect(within(form).queryByRole('radio', { name: 'northwind' })).toBeNull();
    });

    it('reveals the remaining projects behind Other', async () => {
      const user = userEvent.setup();
      await renderApp();
      await user.selectOptions((await openFilter(user)).getByLabelText('Project'), 'maelstrom');
      const form = await openNewWork(user);
      // Not on offer until asked: a project outside the view is the exception.
      expect(within(form).queryByLabelText('Other project')).toBeNull();

      await user.click(within(form).getByRole('radio', { name: 'Other' }));
      const others = within(form).getByLabelText('Other project');
      // Every project the radios do not already name.
      expect([...(others as HTMLSelectElement).options].map((o) => o.value)).toEqual([
        'northwind',
        'riverbend',
      ]);
    });

    it('writes the work against the project the chosen radio names', async () => {
      const user = userEvent.setup();
      const { server } = await renderApp();
      const form = await openNewWork(user);
      await user.click(within(form).getByRole('radio', { name: 'northwind' }));
      await user.type(within(form).getByLabelText('What needs doing?'), 'The export drops a row');
      await user.click(within(form).getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New work' })).toBeNull());
      expect(createdTask(server).project).toBe('northwind');
    });

    it('writes against a project chosen behind Other', async () => {
      const user = userEvent.setup();
      const { server } = await renderApp();
      await user.selectOptions((await openFilter(user)).getByLabelText('Project'), 'maelstrom');
      const form = await openNewWork(user);
      await user.click(within(form).getByRole('radio', { name: 'Other' }));
      await user.selectOptions(within(form).getByLabelText('Other project'), 'riverbend');
      await user.type(within(form).getByLabelText('What needs doing?'), 'Fix the header');
      await user.click(within(form).getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New work' })).toBeNull());
      expect(createdTask(server).project).toBe('riverbend');
    });

    it('offers every project when the canvas draws none', async () => {
      const user = userEvent.setup();
      // The seed's desk holds no terminated agent, so this filter draws nothing.
      // With no view to read a project off, every project is offered rather
      // than an empty fieldset.
      await renderApp({ url: '/desk/graph?agents=terminated' });
      const form = await openNewWork(user);
      for (const name of ['maelstrom', 'northwind', 'riverbend']) {
        expect(within(form).getByRole('radio', { name })).toBeInTheDocument();
      }
    });
  });

  describe('the planning level', () => {
    it('opens on Regular, so the agent proposes before it edits', async () => {
      const user = userEvent.setup();
      await renderApp();
      const form = await openNewWork(user);
      // The middle of the three: no planning session is asked for, and nothing
      // runs unattended. A level the user never chose is the one most tasks get,
      // so the default is the whole of what this asserts.
      expect(within(form).getByRole('radio', { name: 'Regular' })).toBeChecked();
      expect(within(form).getByRole('radio', { name: 'High' })).not.toBeChecked();
      expect(within(form).getByRole('radio', { name: 'None' })).not.toBeChecked();
    });

    it('reads the level a held command and mode name, not the default', async () => {
      const user = userEvent.setup();
      await renderApp();
      // Why the key had to be versioned: a held value merges over the initial
      // one, so a `command` held from a build whose default was High keeps
      // showing High for as long as the key is readable. `useRetained.test.ts`
      // covers the sweep that retires an older version's keys.
      localStorage.setItem(
        retainedKey.newWork(),
        JSON.stringify({ command: 'plan-task', taskMode: 'normal' }),
      );
      const form = await openNewWork(user);
      expect(within(form).getByRole('radio', { name: 'High' })).toBeChecked();
      expect(within(form).getByRole('radio', { name: 'Regular' })).not.toBeChecked();
    });

    /** Save the prose under `level` and return the body the form posted. */
    async function saveAtLevel(level: string) {
      const user = userEvent.setup();
      const { server } = await renderApp();
      const form = await openNewWork(user);
      await user.type(within(form).getByLabelText('What needs doing?'), 'The export drops a row');
      await user.click(within(form).getByRole('radio', { name: level }));
      await user.click(within(form).getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New work' })).toBeNull());
      const create = server.requests.find((r) => r.method === 'POST' && r.path === '/api/tasks');
      return create!.body as { command: string; mode: string };
    }

    it('sends the chosen level as the pair it stands for', async () => {
      // One case, not one per level: `protocol/planningLevel.test.ts` owns the
      // table. What the form has to prove is that a chosen radio reaches the
      // POST body as both fields, which is the wiring this layer can break.
      expect(await saveAtLevel('High')).toMatchObject({ command: 'plan-task', mode: 'normal' });
    });

    it("offers the chosen project's task skills after None, and sends the skill's pair", async () => {
      const user = userEvent.setup();
      const { server } = await renderApp();
      const form = await openNewWork(user);
      await user.click(within(form).getByRole('radio', { name: 'maelstrom' }));
      // maelstrom names no task skill; northwind names one.
      expect(within(form).queryByRole('radio', { name: 'Provision project' })).toBeNull();
      await user.click(within(form).getByRole('radio', { name: 'northwind' }));
      const planning = within(form).getByRole('group', { name: 'Planning' });
      expect(
        within(planning).getByRole('radio', { name: 'Provision project' }),
      ).toBeInTheDocument();

      await user.type(within(form).getByLabelText('What needs doing?'), 'Set up the account');
      await user.click(within(planning).getByRole('radio', { name: 'Provision project' }));
      await user.click(within(form).getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New work' })).toBeNull());
      const create = server.requests.find((r) => r.method === 'POST' && r.path === '/api/tasks');
      expect(create!.body).toMatchObject({ command: 'provision-project', mode: 'normal' });
    });

    it("offers the chosen project's task skills to the Linear kind too", async () => {
      const user = userEvent.setup();
      await renderApp();
      const form = await openNewWork(user);
      await user.click(within(form).getByRole('radio', { name: 'northwind' }));
      await user.click(within(form).getByRole('button', { name: 'Linear' }));
      const planning = within(form).getByRole('group', { name: 'Planning' });
      expect(
        within(planning).getByRole('radio', { name: 'Provision project' }),
      ).toBeInTheDocument();
    });
  });

  describe('the advanced command and mode', () => {
    /** Open the dialog with Advanced unfolded. */
    async function openAdvanced(user: ReturnType<typeof userEvent.setup>) {
      const form = await openNewWork(user);
      await user.click(within(form).getByText('Advanced'));
      return form;
    }

    it('says N/A when the two fields name a pair no level stands for', async () => {
      const user = userEvent.setup();
      await renderApp();
      const form = await openAdvanced(user);
      // An execute task under `normal`: legal in the notebook, and off the map.
      await user.selectOptions(within(form).getByLabelText('Mode'), 'normal');

      expect(within(form).getByRole('radio', { name: 'N/A' })).toBeChecked();
      for (const level of ['High', 'Regular', 'None']) {
        expect(within(form).getByRole('radio', { name: level })).not.toBeChecked();
      }
    });

    it('hides N/A again once the fields name a level', async () => {
      const user = userEvent.setup();
      await renderApp();
      const form = await openAdvanced(user);
      await user.selectOptions(within(form).getByLabelText('Mode'), 'normal');
      expect(within(form).getByRole('radio', { name: 'N/A' })).toBeInTheDocument();

      // Back onto the map: the pair reads as a level, so N/A has nothing to say.
      await user.selectOptions(within(form).getByLabelText('Mode'), 'auto');
      expect(within(form).getByRole('radio', { name: 'None' })).toBeChecked();
      expect(within(form).queryByRole('radio', { name: 'N/A' })).toBeNull();
    });

    it('re-reads the level when the command changes to one a level names', async () => {
      const user = userEvent.setup();
      await renderApp();
      const form = await openAdvanced(user);
      await user.selectOptions(within(form).getByLabelText('Mode'), 'normal');
      // `plan-task` under `normal` is High, so editing the command alone lands
      // the level: the radio and the two fields are one value, not two.
      await user.type(within(form).getByLabelText('Command'), 'plan-task');

      await waitFor(() => expect(within(form).getByRole('radio', { name: 'High' })).toBeChecked());
    });

    it("offers each task skill's command under its label, and reads it back as the skill", async () => {
      const user = userEvent.setup();
      await renderApp();
      const form = await openNewWork(user);
      await user.click(within(form).getByRole('radio', { name: 'northwind' }));
      await user.click(within(form).getByText('Advanced'));
      await user.selectOptions(within(form).getByLabelText('Mode'), 'normal');
      await user.click(within(form).getByLabelText('Command'));
      await user.click(await screen.findByRole('option', { name: /Provision project/ }));

      expect(within(form).getByLabelText('Command')).toHaveValue('provision-project');
      expect(within(form).getByRole('radio', { name: 'Provision project' })).toBeChecked();
    });

    it('writes both fields when a level is chosen', async () => {
      const user = userEvent.setup();
      await renderApp();
      const form = await openAdvanced(user);
      await user.click(within(form).getByRole('radio', { name: 'High' }));

      // Choosing a level is what sets the pair, so Advanced shows what will be
      // written rather than a stale default.
      expect(within(form).getByLabelText('Command')).toHaveValue('plan-task');
      expect(within(form).getByLabelText('Mode')).toHaveValue('normal');
    });
  });

  describe('links to other tasks', () => {
    /**
     * Open the form, type the prose a task needs, and pick `title` in the list field
     * `field` under Advanced.
     */
    async function openWithLink(
      user: ReturnType<typeof userEvent.setup>,
      field: 'Follows' | 'Followed by',
      title: RegExp,
    ) {
      const form = await openNewWork(user);
      await user.click(within(form).getByRole('radio', { name: 'northwind' }));
      await user.type(within(form).getByLabelText('What needs doing?'), 'Check the indexes');
      await user.click(within(form).getByText('Advanced'));
      await user.click(within(form).getByRole('combobox', { name: field }));
      await user.click(within(form).getByRole('option', { name: title }));
      return form;
    }

    it('sends the tasks in Follows as the new task follows', async () => {
      const user = userEvent.setup();
      const { server } = await renderApp();
      const form = await openWithLink(user, 'Follows', /Migrate to Postgres 16/);
      await user.click(within(form).getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New work' })).toBeNull());
      const sent = server.requests.find((r) => r.method === 'POST' && r.path === '/api/tasks');
      expect(sent?.body).toMatchObject({ follows: ['NORT-9'] });
    });

    it('adds the new task to the follows of each task in Followed by, and keeps what each had', async () => {
      const user = userEvent.setup();
      const { server } = await renderApp();
      // NORT-9.1 already follows NORT-9.
      const form = await openWithLink(user, 'Followed by', /Watch the migration PR/);
      await user.click(within(form).getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New work' })).toBeNull());
      const { id } = createdTask(server);
      const sent = server.requests.find((r) => r.method === 'POST' && r.path === '/api/tasks');
      expect(sent?.body).not.toHaveProperty('follows');
      const linked = server.requests.find(
        (r) => r.method === 'PATCH' && r.path === '/api/tasks/NORT-9.1',
      );
      expect(linked?.body).toEqual({ follows: ['NORT-9', id] });
    });

    it('says the task was created when a Followed by link is refused, and does not create it twice', async () => {
      const user = userEvent.setup();
      const { server } = await renderApp();
      server.refuse(/^PATCH \/api\/tasks\/NORT-12$/, {
        status: 400,
        code: 'invalid',
        message: 'That would make a cycle',
      });
      const form = await openWithLink(user, 'Followed by', /Watch the migration PR/);
      // A task in Followed by is not offered in Follows: it would make a cycle.
      await user.click(within(form).getByRole('combobox', { name: 'Follows' }));
      expect(within(form).queryByRole('option', { name: /Watch the migration PR/ })).toBeNull();
      await user.click(within(form).getByRole('combobox', { name: 'Followed by' }));
      await user.click(within(form).getByRole('option', { name: /Rotate auth tokens/ }));
      await user.click(within(form).getByRole('button', { name: 'Save' }));

      const error = await within(form).findByTestId('new-work-error');
      const { id } = createdTask(server);
      // The first link landed before the second was refused, and stays.
      const linked = server.requests.find(
        (r) => r.method === 'PATCH' && r.path === '/api/tasks/NORT-9.1',
      );
      expect(linked?.body).toEqual({ follows: ['NORT-9', id] });
      expect(error).toHaveTextContent(`Created ${id}, but NORT-12 could not follow it`);
      expect(error).toHaveTextContent('That would make a cycle');
      expect(error).toHaveTextContent('It now comes before NORT-9.1');
      expect(screen.getByRole('dialog', { name: 'New work' })).toBeVisible();
      // The draft is released, so there is nothing left to Save again.
      expect(within(form).getByLabelText('What needs doing?')).toHaveValue('');
      expect(within(form).getByRole('button', { name: 'Save' })).toBeDisabled();
    });
  });

  it.each([
    ['Priority', 'high'],
    ['Model', 'claude:opus'],
    ['Execute Model', 'claude:sonnet'],
  ])('shows %s while Advanced is folded, once it is not the default', async (label, value) => {
    const user = userEvent.setup();
    await renderApp();
    const form = await openNewWork(user);
    expect(within(form).queryByLabelText(label)).toBeNull();
    await user.click(within(form).getByText('Advanced'));
    await user.selectOptions(within(form).getByLabelText(label), value);
    await user.click(within(form).getByText('Advanced'));

    expect(within(form).getByLabelText(label)).toHaveValue(value);
    // The planning-level radios show Command and Mode, so those stay folded. So does an empty
    // link list.
    expect(within(form).queryByLabelText('Command')).toBeNull();
    expect(listChips(form, 'Follows')).toBeNull();
    expect(listChips(form, 'Followed by')).toBeNull();
  });

  it('starts a free agent with an attached image in its prompt', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    const form = await openNewWork(user);
    await user.click(within(form).getByRole('button', { name: 'Free agent' }));
    await user.type(within(form).getByLabelText('Branch'), 'feat/logs');

    await attachPng(user, form);
    const draft = within(form).getByLabelText('What needs doing?');
    await user.type(draft, 'why does this look wrong?');
    await user.click(within(form).getByRole('button', { name: 'Start' }));

    const started = await waitFor(() => {
      const found = server.requests.find((r) => r.method === 'POST' && r.path === '/api/agents');
      expect(found).toBeDefined();
      return found!;
    });
    const body = started.body as { prompt: string };
    // A free agent has no say to carry an image block, so the prompt carries
    // the token the agent reads from disk.
    expect(body.prompt).toContain('{{MAEL_TASK_DIR}}');
    expect(body.prompt).toContain('why does this look wrong?');
  });

  it('attaches an image to a task, which stores the portable token', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    const form = await openNewWork(user);
    await user.type(within(form).getByLabelText('What needs doing?'), 'Fix the header');

    // One attach control on this surface: the prose field *is* the task's
    // content, so there is no second field to ask for the same text twice.
    await attachPng(user, form);
    await user.click(within(form).getByRole('button', { name: 'Save' }));

    const created = await waitFor(() => {
      const found = server.requests.find((r) => r.method === 'POST' && r.path === '/api/tasks');
      expect(found).toBeDefined();
      return found!;
    });
    // The stored content holds the token, never the fetch URL: it has to
    // survive a re-clone on another machine.
    expect((created.body as { content: string }).content).toContain('{{MAEL_TASK_DIR}}');
  });
});
