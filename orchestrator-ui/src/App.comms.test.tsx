import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { act } from 'react';
import userEvent from '@testing-library/user-event';
import { paneItem } from './test/appHelpers';
import { renderApp } from './test/renderApp';

describe('the comms view', () => {
  const goToComms = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(paneItem('Comms'));
    return screen.getByTestId('comm-list');
  };
  const row = (id: string) =>
    document.querySelector(
      `[data-testid="comm-list"] tr[data-comm-id="${id}"]`,
    ) as HTMLElement | null;
  const listedIds = () =>
    [...document.querySelectorAll('[data-testid="comm-list"] tr[data-comm-id]')].map((r) =>
      r.getAttribute('data-comm-id'),
    );

  it('lists each open comm with its recipients, its task count and its highest landing', async () => {
    const user = userEvent.setup();
    await renderApp({ scenario: 'comms' });
    await goToComms(user);

    expect(listedIds()).toEqual(['c1', 'c2']);
    expect(row('c1')).toHaveTextContent('Order export is live');
    expect(row('c1')).toHaveTextContent('#sales');
    expect(row('c1')).toHaveTextContent('ops@northwind.test');
    expect(row('c1')).toHaveTextContent('2 tasks');
    // NORT-20 is live and NORT-21 has reached UAT: the comm reads its furthest task.
    expect(within(row('c1')!).getByTestId('comm-landing')).toHaveTextContent('live');
    // NORT-22 merged, NORT-23 done, NORT-12 not done.
    expect(row('c2')).toHaveTextContent('3 tasks');
    expect(within(row('c2')!).getByTestId('comm-landing')).toHaveTextContent('merged');
  });

  it('lists a closed comm only on the All side of the switch', async () => {
    const user = userEvent.setup();
    await renderApp({ scenario: 'comms' });
    await goToComms(user);
    expect(row('c3')).toBeNull();

    await user.click(screen.getByRole('radio', { name: 'All' }));
    expect(row('c3')).toHaveAttribute('data-closed', 'true');
  });

  it('says so when there is no comm', async () => {
    const user = userEvent.setup();
    await renderApp();
    await goToComms(user);
    await waitFor(() => expect(screen.getByTestId('comm-list')).toHaveTextContent('No comms yet.'));
  });

  it('asks before a row click drops a typed new comm, then opens that row', async () => {
    const user = userEvent.setup();
    await renderApp({ scenario: 'comms' });
    await goToComms(user);
    await user.click(screen.getByRole('button', { name: 'New comm' }));
    const editor = screen.getByRole('region', { name: 'New comm' });
    await user.type(within(editor).getByLabelText('Title'), 'Never saved');

    await user.click(within(row('c1')!).getByRole('button', { name: 'Order export is live' }));
    expect(within(editor).getByText('Throw away your changes?')).toBeInTheDocument();

    await user.click(within(editor).getByRole('button', { name: 'Discard' }));
    expect(await screen.findByRole('region', { name: 'Order export is live' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'New comm' })).toBeNull();
    expect(row('c1')).toHaveAttribute('data-open');
  });

  it('writes a new comm, edits its recipients, links a task and closes it', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp({ scenario: 'comms' });
    await goToComms(user);
    const created = () => listedIds().filter((id) => id?.startsWith('new'));

    // Write it.
    await user.click(screen.getByRole('button', { name: 'New comm' }));
    let editor = within(screen.getByRole('region', { name: 'New comm' }));
    await user.type(editor.getByLabelText('Title'), 'Tell finance about refunds');
    await user.type(editor.getByLabelText('Recipients'), '#finance{Enter}');
    await user.click(editor.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(created()).toHaveLength(1));
    const id = created()[0]!;
    expect(server.world.comms[id]).toMatchObject({
      title: 'Tell finance about refunds',
      recipients: ['#finance'],
    });

    // The editor stays open on it, where the links are, beside the list: its row is the open one.
    editor = within(await screen.findByRole('region', { name: 'Tell finance about refunds' }));
    expect(editor.getByText('No task is linked yet.')).toBeInTheDocument();
    await waitFor(() => expect(row(id)).toHaveAttribute('data-open'));

    // Edit its recipients: drop one, add one.
    await user.click(editor.getByRole('button', { name: 'Remove #finance' }));
    await user.type(editor.getByLabelText('Recipients'), 'cfo@northwind.test{Enter}');
    await user.click(editor.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(row(id)).toHaveTextContent('cfo@northwind.test'));
    expect(row(id)).not.toHaveTextContent('#finance');

    // Link a task that has merged, and read its landing strip.
    await user.click(within(row(id)!).getByRole('button', { name: 'Tell finance about refunds' }));
    editor = within(await screen.findByRole('region', { name: 'Tell finance about refunds' }));
    await user.type(editor.getByLabelText('Link a task'), 'NORT-22');
    await user.click(editor.getByRole('button', { name: 'Link' }));
    await waitFor(() => expect(server.world.tasks['NORT-22']!.comms).toEqual(['c2', id]));
    const linked = await waitFor(() => {
      const item = screen
        .getByRole('region', { name: 'Tell finance about refunds' })
        .querySelector('[data-task-id="NORT-22"]');
      expect(item).not.toBeNull();
      return item as HTMLElement;
    });
    expect(within(linked).getByTestId('landing-strip')).toHaveTextContent(
      'merged · UAT ○ · live ?',
    );
    await waitFor(() =>
      expect(within(row(id)!).getByTestId('comm-landing')).toHaveTextContent('merged'),
    );

    // Close comm would close the editor too, so it waits while an edit is unsaved.
    await user.type(editor.getByLabelText('Title'), '!');
    expect(editor.getByRole('button', { name: 'Close comm' })).toBeDisabled();
    await user.type(editor.getByLabelText('Title'), '{Backspace}');

    // Close it: it leaves the open list, and All brings it back.
    await user.click(editor.getByRole('button', { name: 'Close comm' }));
    await waitFor(() => expect(row(id)).toBeNull());
    expect(server.world.comms[id]!.closedAt).not.toBe('');
    await user.click(screen.getByRole('radio', { name: 'All' }));
    expect(row(id)).toHaveAttribute('data-closed', 'true');
  });

  it("fills a new comm's project from its category's default project", async () => {
    const user = userEvent.setup();
    const { server } = await renderApp({ scenario: 'comms', url: '/comms?project=maelstrom' });

    await user.click(await screen.findByRole('button', { name: 'New comm' }));
    const editor = within(screen.getByRole('region', { name: 'New comm' }));
    const project = editor.getByLabelText('Project') as HTMLSelectElement;
    await user.type(editor.getByLabelText('Title'), 'Tell support');
    // c1 and c2 are release comms for northwind; c3, closed, is support for riverbend.
    await user.type(editor.getByLabelText('Category'), 'support');
    expect(project.value).toBe('riverbend');
    await user.clear(editor.getByLabelText('Category'));
    await user.type(editor.getByLabelText('Category'), 'release');
    expect(project.value).toBe('northwind');
    // A category no comm uses has no default project, so the filter bar's project stands.
    await user.clear(editor.getByLabelText('Category'));
    await user.type(editor.getByLabelText('Category'), 'brand new');
    expect(project.value).toBe('maelstrom');

    // A project the user picked stays, whatever the category becomes.
    await user.selectOptions(project, 'riverbend');
    await user.selectOptions(project, 'maelstrom');
    await user.clear(editor.getByLabelText('Category'));
    await user.type(editor.getByLabelText('Category'), 'support');
    expect(project.value).toBe('maelstrom');

    await user.click(editor.getByRole('button', { name: 'Create' }));
    await waitFor(() =>
      expect(Object.values(server.world.comms).find((c) => c.id.startsWith('new'))).toMatchObject({
        category: 'support',
        project: 'maelstrom',
      }),
    );
  });

  it('makes a task from a comm, linked to it, through New work', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp({ scenario: 'comms' });
    await goToComms(user);

    await user.click(within(row('c1')!).getByRole('button', { name: 'Order export is live' }));
    const editor = within(await screen.findByRole('region', { name: 'Order export is live' }));
    await user.click(editor.getByRole('button', { name: 'New task' }));

    const form = within(await screen.findByRole('dialog', { name: 'New work' }));
    expect(form.getByLabelText('Title')).toHaveValue('Order export is live');
    expect(form.getByLabelText('What needs doing?')).toHaveValue(
      'Sales asked to hear when customers can download their orders.',
    );
    expect(form.getByRole('radio', { name: 'northwind' })).toBeChecked();
    expect(form.getByTestId('new-work-comms')).toHaveTextContent(
      'Links to c1 · Order export is live',
    );
    await user.click(form.getByRole('button', { name: 'Save' }));

    const made = await waitFor(() => {
      const task = Object.values(server.world.tasks).find((t) => t.id.includes('/NEW-'));
      expect(task).toBeDefined();
      return task!;
    });
    expect(made.comms).toEqual(['c1']);
    await waitFor(() =>
      expect(
        screen
          .getByRole('region', { name: 'Order export is live' })
          .querySelector(`[data-task-id="${made.id}"]`),
      ).not.toBeNull(),
    );
  });

  it("keeps the prose New work already holds over the comm's content", async () => {
    const user = userEvent.setup();
    await renderApp({ scenario: 'comms' });
    await user.click(screen.getByRole('button', { name: 'New' }));
    let form = within(await screen.findByRole('dialog', { name: 'New work' }));
    await user.type(form.getByLabelText('What needs doing?'), 'My own words');
    await user.click(form.getByRole('button', { name: 'Close' }));

    await goToComms(user);
    await user.click(within(row('c1')!).getByRole('button', { name: 'Order export is live' }));
    const editor = within(await screen.findByRole('region', { name: 'Order export is live' }));
    await user.click(editor.getByRole('button', { name: 'New task' }));
    form = within(await screen.findByRole('dialog', { name: 'New work' }));
    expect(form.getByLabelText('What needs doing?')).toHaveValue('My own words');
    expect(form.getByLabelText('Title')).toHaveValue('Order export is live');
  });

  it("replaces one comm's seeded prose with the next comm's", async () => {
    const user = userEvent.setup();
    await renderApp({ scenario: 'comms' });
    await goToComms(user);
    const newTaskFrom = async (title: string) => {
      await user.click(within(document.body).getByRole('button', { name: title }));
      const editor = within(await screen.findByRole('region', { name: title }));
      await user.click(editor.getByRole('button', { name: 'New task' }));
      return within(await screen.findByRole('dialog', { name: 'New work' }));
    };

    let form = await newTaskFrom('Order export is live');
    await user.click(form.getByRole('button', { name: 'Close' }));
    await user.keyboard('{Escape}');
    form = await newTaskFrom('Refunds retry on their own');
    expect(form.getByLabelText('What needs doing?')).toHaveValue(
      'Support wants to stop retrying failed refunds by hand.',
    );
    expect(form.getByTestId('new-work-comms')).toHaveTextContent('Links to c2');
    expect(form.getByTestId('new-work-comms')).not.toHaveTextContent('c1');
  });

  it("offers the tasks viewed most recently first in a comm's task picker", async () => {
    const user = userEvent.setup();
    const { router } = await renderApp({ scenario: 'comms', url: '/tasks?edit=NORT-23' });
    await screen.findByRole('region', { name: 'Reword the refund email' });
    await router.navigate('/tasks?edit=NORT-22');
    await screen.findByRole('region', { name: 'Retry a failed refund webhook' });
    // NORT-20 is viewed last, but c1 already links it, so it is not offered.
    await router.navigate('/tasks?edit=NORT-20');
    await screen.findByRole('region', { name: 'Export orders as CSV' });
    await router.navigate('/tasks');
    await goToComms(user);

    await user.click(within(row('c1')!).getByRole('button', { name: 'Order export is live' }));
    const editor = within(await screen.findByRole('region', { name: 'Order export is live' }));
    await user.click(editor.getByLabelText('Link a task'));
    const offer = screen.getByRole('listbox');
    expect(offer).toHaveTextContent('Recent');
    expect(
      within(offer)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['NORT-22Retry a failed refund webhook', 'NORT-23Reword the refund email']);

    // Typing searches every task, not only the recent ones.
    await user.type(editor.getByLabelText('Link a task'), 'NORT-2');
    expect(screen.getByRole('listbox')).not.toHaveTextContent('Recent');
    expect(within(screen.getByRole('listbox')).getAllByRole('option').length).toBeGreaterThan(1);
  });

  it("links and unlinks comms from a task's editor, recent comms first", async () => {
    const user = userEvent.setup();
    const { server, router } = await renderApp({ scenario: 'comms' });
    await goToComms(user);
    // Viewing c1 is what puts it first in the task's picker.
    await user.click(within(row('c1')!).getByRole('button', { name: 'Order export is live' }));
    await screen.findByRole('region', { name: 'Order export is live' });
    await user.keyboard('{Escape}');

    await router.navigate('/tasks?edit=NORT-12');
    const dialog = await screen.findByRole('region', {
      name: server.world.tasks['NORT-12']!.title,
    });
    const comms = within(within(dialog).getByRole('region', { name: 'Comms' }));
    expect(comms.getByText('Refunds retry on their own')).toBeInTheDocument();

    await user.click(comms.getByLabelText('Link a comm'));
    const offer = screen.getByRole('listbox');
    expect(offer).toHaveTextContent('Recent');
    expect(
      within(offer)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['c1Lantern · Order export is live']);
    await user.click(within(offer).getByRole('option'));
    await user.click(comms.getByRole('button', { name: 'Link' }));
    await waitFor(() => expect(server.world.tasks['NORT-12']!.comms).toEqual(['c2', 'c1']));
    await waitFor(() => expect(comms.getByText('Order export is live')).toBeInTheDocument());

    await user.click(comms.getByRole('button', { name: 'Unlink c2' }));
    await waitFor(() => expect(server.world.tasks['NORT-12']!.comms).toEqual(['c1']));
  });

  it('unlinks a task from a comm', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp({ scenario: 'comms' });
    await goToComms(user);

    await user.click(within(row('c1')!).getByRole('button', { name: 'Order export is live' }));
    const editor = within(await screen.findByRole('region', { name: 'Order export is live' }));
    await user.click(editor.getByRole('button', { name: 'Unlink NORT-20' }));

    await waitFor(() => expect(server.world.tasks['NORT-20']!.comms).toEqual([]));
    await waitFor(() => expect(row('c1')).toHaveTextContent('1 task'));
    // NORT-21 is at UAT, so that is now the furthest the comm has landed.
    expect(within(row('c1')!).getByTestId('comm-landing')).toHaveTextContent('uat');
  });

  it('drafts an update for each comm with news, and the queue size drops to 0', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp({ scenario: 'comms' });
    await goToComms(user);
    expect(row('c1')).not.toHaveTextContent('draft');

    // c1 queues NORT-20 and NORT-21; c2 queues NORT-22 and NORT-23.
    await user.click(screen.getByRole('button', { name: 'Draft updates (4)' }));

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Draft updates' })).toBeDisabled(),
    );
    expect(row('c1')).toHaveTextContent('draft');
    expect(row('c2')).toHaveTextContent('draft');
    expect(server.world.comms['c1']!.updates.map((u) => [u.id, u.state])).toEqual([
      ['c1.1', 'sent'],
      ['c1.2', 'draft'],
    ]);
  });

  it('edits a draft update, saves it, and marks it sent with an edit not yet saved', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp({ scenario: 'comms' });
    await goToComms(user);
    await user.click(screen.getByRole('button', { name: 'Draft updates (4)' }));
    await waitFor(() => expect(row('c1')).toHaveTextContent('draft'));

    await user.click(within(row('c1')!).getByRole('button', { name: 'Order export is live' }));
    const editor = within(await screen.findByRole('region', { name: 'Order export is live' }));
    const updates = within(editor.getByRole('region', { name: 'Updates' }));
    // Newest first: the draft over the update already sent.
    expect(
      [...updates.getAllByRole('listitem')].map((u) => u.getAttribute('data-update-id')),
    ).toEqual(['c1.2', 'c1.1']);
    expect(updates.getByText('Order export is on UAT: try it before Friday.')).toBeInTheDocument();

    const text = updates.getByLabelText('c1.2');
    await user.clear(text);
    await user.type(text, 'Order export is live for everyone.');
    await user.click(updates.getByRole('button', { name: 'Save update' }));
    await waitFor(() =>
      expect(server.world.comms['c1']!.updates[1]!.content).toBe(
        'Order export is live for everyone.',
      ),
    );

    // Mark sent carries the edit Save update has not written yet.
    await waitFor(() =>
      expect(updates.getByRole('button', { name: 'Save update' })).toBeDisabled(),
    );
    await user.type(text, ' CSV is under Orders.');
    await user.click(updates.getByRole('button', { name: 'Mark sent' }));
    const sent = 'Order export is live for everyone. CSV is under Orders.';
    await waitFor(() =>
      expect(server.world.comms['c1']!.updates[1]).toMatchObject({ state: 'sent', content: sent }),
    );
    await waitFor(() => expect(updates.queryByRole('textbox')).toBeNull());
    expect(updates.getByText(sent)).toBeInTheDocument();
    await waitFor(() => expect(row('c1')).not.toHaveTextContent('draft'));
  });

  it('is a view on the narrow layout too', async () => {
    const user = userEvent.setup();
    await renderApp({ scenario: 'comms', viewport: 'narrow' });
    await goToComms(user);
    expect(listedIds()).toEqual(['c1', 'c2']);
  });
});

describe('the comm filter', () => {
  const listed = () =>
    [...document.querySelectorAll('[data-testid="task-list"] [data-task-id]')]
      .map((r) => r.getAttribute('data-task-id'))
      .sort();
  const drawn = () =>
    [...document.querySelectorAll('[data-testid="task-node"]')]
      .map((n) => n.getAttribute('data-task-id'))
      .sort();

  it("lists only the comm's tasks, from the comm list's task count", async () => {
    const user = userEvent.setup();
    const { router } = await renderApp({ scenario: 'comms', url: '/comms' });
    const count = await screen.findByRole('link', { name: '3 tasks' });
    await user.click(count);

    // Every status: a comm's tasks are mostly done.
    await waitFor(() => expect(listed()).toEqual(['NORT-12', 'NORT-22', 'NORT-23']));
    expect(router.state.location.search).toContain('comm=c2');
    expect(screen.getByLabelText('Comm')).toHaveValue('c2');

    await user.selectOptions(screen.getByLabelText('Comm'), 'c1');
    await waitFor(() => expect(listed()).toEqual(['NORT-20', 'NORT-21']));
  });

  it('draws only the nodes of tasks linked to the comm on the Desk', async () => {
    await renderApp({ scenario: 'comms', url: '/desk?comm=c2' });
    // No free agent and no empty worktree: neither has a task to link.
    await waitFor(() => expect(drawn()).toEqual(['NORT-12']));
    expect(
      document.querySelectorAll('[data-testid="worktree-box"][data-empty="true"]'),
    ).toHaveLength(0);
  });
});

describe('the comm chips', () => {
  const node = (taskId: string) =>
    document.querySelector(`[data-testid="task-node"][data-task-id="${taskId}"]`) as HTMLElement;

  it("ends a node's facts with its comm's codename, titled with the comm", async () => {
    await renderApp({ scenario: 'comms' });
    await waitFor(() => expect(node('NORT-12')).not.toBeNull());
    const chip = within(node('NORT-12')).getByRole('button', { name: 'Night Owl' });
    expect(chip).toHaveAttribute('title', 'Night Owl: Refunds retry on their own');
  });

  it('names each comm, and shows an id where a comm has no codename', async () => {
    const { server } = await renderApp({ scenario: 'comms' });
    await waitFor(() => expect(node('NORT-12')).not.toBeNull());
    await act(async () => {
      server.change({ kind: 'task', ids: ['NORT-12'] }, (w) => {
        w.tasks['NORT-12'] = { ...w.tasks['NORT-12']!, comms: ['c3', 'c1', 'c2'] };
      });
    });
    // c3 has no codename: its id stands in.
    await waitFor(() => expect(within(node('NORT-12')).getByRole('button', { name: 'c3' })));
    expect(
      within(node('NORT-12'))
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['c3', 'Lantern', 'Night Owl']);
  });

  const row = (taskId: string) =>
    document.querySelector(`[data-testid="deck-row"][data-task-id="${taskId}"]`) as HTMLElement;

  it("ends a list row with its comm's codename, in place of the phase word", async () => {
    await renderApp({ scenario: 'comms', url: '/desk/list' });
    await waitFor(() => expect(row('NORT-12')).not.toBeNull());
    // The row is a link, so its chip is text, not a button.
    expect(row('NORT-12')).toHaveTextContent('Night Owl');
    expect(within(row('NORT-12')).queryByRole('button', { name: 'Night Owl' })).toBeNull();
    expect(row('NORT-12')).not.toHaveTextContent(/SHAPE|PLAN|BUILD|LAND/);
  });

  it("ends a kanban card with its comm's codename, as text under the card's link", async () => {
    await renderApp({ scenario: 'comms', url: '/desk/kanban' });
    const card = () =>
      document.querySelector<HTMLElement>('[data-testid="kanban-card"][data-task-id="NORT-12"]')!;
    await waitFor(() => expect(card()).not.toBeNull());
    expect(card()).toHaveTextContent('Night Owl');
    expect(within(card()).queryByRole('button', { name: 'Night Owl' })).toBeNull();
  });

  it('opens the comm from a chip as a side sheet over the desk, and leaves the node as it was', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp({ scenario: 'comms' });
    await waitFor(() => expect(node('NORT-12')).not.toBeNull());
    await user.click(within(node('NORT-12')).getByRole('button', { name: 'Night Owl' }));

    const editor = await screen.findByRole('dialog', { name: 'Refunds retry on their own' });
    expect(within(editor).getByLabelText('Codename')).toHaveValue('Night Owl');
    expect(router.state.location.pathname).toBe('/desk/graph');
    expect(node('NORT-12')).not.toHaveAttribute('data-expanded');
  });

  it("names the comms in a task's expanded card facts, and opens one; none on a task that feeds none", async () => {
    const user = userEvent.setup();
    const { router } = await renderApp({
      scenario: 'comms',
      url: '/desk/graph/task/NORT-12',
    });
    const facts = () => within(screen.getByTestId('node-id-line'));
    await user.click(await facts().findByRole('button', { name: 'Night Owl' }));
    expect(await screen.findByRole('dialog', { name: 'Refunds retry on their own' })).toBeVisible();

    await act(() => router.navigate('/desk/graph/task/NORT-7'));
    await screen.findByTestId('node-id-line');
    expect(facts().queryByRole('button')).toBeNull();
  });

  it("sets a comm's codename in its editor, and the list shows it", async () => {
    const user = userEvent.setup();
    await renderApp({ scenario: 'comms', url: '/comms?cdetail=c2' });
    // On the Comms pane the comm draws beside the list.
    const editor = await screen.findByRole('region', { name: 'Refunds retry on their own' });
    const field = within(editor).getByLabelText('Codename');
    await user.clear(field);
    await user.type(field, 'Heron');
    await user.click(within(editor).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(screen.queryByTestId('comm-editor')).toBeNull());
    const row = document.querySelector('[data-testid="comm-list"] tr[data-comm-id="c2"]')!;
    await waitFor(() =>
      expect(within(row as HTMLElement).getByRole('button', { name: 'Heron' })).toBeVisible(),
    );
  });
});
