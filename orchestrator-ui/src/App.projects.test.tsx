import { describe, expect, it } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { fakeSystem } from './fake/fakeServer';
import { faultKey } from './fake/operations';
import { paneItem } from './test/appHelpers';
import { renderApp } from './test/renderApp';

describe('the projects view', () => {
  const row = (id: string) =>
    document.querySelector(
      `[data-testid="project-list"] [data-project-id="${id}"]`,
    ) as HTMLElement | null;
  const listedIds = () =>
    [...document.querySelectorAll('[data-testid="project-list"] [data-project-id]')].map((r) =>
      r.getAttribute('data-project-id'),
    );
  const openAdd = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(await screen.findByRole('button', { name: 'Add project' }));
    return within(screen.getByRole('dialog', { name: 'Add project' }));
  };
  const taskPosts = (server: { requests: { method: string; path: string; body?: unknown }[] }) =>
    server.requests.filter((r) => r.path === '/api/tasks' && r.method === 'POST');
  const setUpPost = (project: string) => ({
    method: 'POST',
    path: '/api/tasks',
    body: {
      project,
      title: `Set up ${project}`,
      branch: 'chore/setup-project',
      command: 'setup-project',
      mode: 'normal',
      launch: true,
    },
  });

  it('is a tab, at /projects, with one row per project of the world', async () => {
    const user = userEvent.setup();
    const { server, router } = await renderApp();
    const topBar = within(screen.getByTestId('top-bar'));
    expect(topBar.getByLabelText('Project')).toBeInTheDocument();
    await user.click(paneItem('Projects'));
    expect(router.state.location.pathname).toBe('/projects');
    // The view lists every project, so the bar offers no Project filter.
    expect(topBar.queryByLabelText('Project')).toBeNull();

    const projects = Object.keys(server.world.projects).sort();
    await waitFor(() => expect(listedIds()).toEqual(projects));
    const open = Object.values(server.world.worktrees).filter(
      (w) => w.project === projects[0] && !w.isClosed,
    ).length;
    expect(row(projects[0]!)).toHaveTextContent(`${open} open`);
  });

  it('adds a project from its git URL, then sets it up before the dialog closes', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp({ url: '/projects' });
    const dialog = await openAdd(user);

    await user.type(dialog.getByLabelText('Git URL'), 'git@github.com:acme/demo.git');
    await user.click(dialog.getByRole('button', { name: 'Add' }));

    await waitFor(() => expect(row('demo')).not.toBeNull());
    // The Project dialog of the new project takes the Add dialog's place.
    await screen.findByRole('dialog', { name: 'demo' });
    expect(screen.queryByRole('dialog', { name: 'Add project' })).toBeNull();
    expect(
      server.requests.filter((r) => r.path === '/api/projects' && r.method === 'POST'),
    ).toEqual([
      { method: 'POST', path: '/api/projects', body: { gitUrl: 'git@github.com:acme/demo.git' } },
    ]);
    expect(taskPosts(server)).toEqual([setUpPost('demo')]);
  });

  it('keeps the dialog open on a failed set-up, and retries the set-up alone', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp({ url: '/projects' });
    server.refuse(/POST \/api\/tasks$/, {
      status: 500,
      code: 'internal',
      message: 'The notebook is locked',
    });
    const dialog = await openAdd(user);

    await user.type(dialog.getByLabelText('Git URL'), 'git@github.com:acme/demo.git');
    await user.click(dialog.getByRole('button', { name: 'Add' }));

    expect(await dialog.findByRole('alert')).toHaveTextContent('The notebook is locked');
    expect(row('demo')).not.toBeNull();
    server.allow();
    await user.click(dialog.getByRole('button', { name: 'Retry set-up' }));

    await screen.findByRole('dialog', { name: 'demo' });
    expect(screen.queryByRole('dialog', { name: 'Add project' })).toBeNull();
    expect(
      server.requests.filter((r) => r.path === '/api/projects' && r.method === 'POST'),
    ).toHaveLength(1);
    expect(taskPosts(server).at(-1)).toEqual(setUpPost('demo'));
  });

  it('adds a project and sets nothing up with the box off', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp({ url: '/projects' });
    const dialog = await openAdd(user);

    await user.click(dialog.getByLabelText('Set up after adding'));
    await user.type(dialog.getByLabelText('Git URL'), 'git@github.com:acme/demo.git');
    await user.click(dialog.getByRole('button', { name: 'Add' }));

    await screen.findByRole('dialog', { name: 'demo' });
    expect(row('demo')).not.toBeNull();
    expect(taskPosts(server)).toEqual([]);
  });

  it('opens a project from its row, with its facts in the URL-held dialog', async () => {
    const user = userEvent.setup();
    const { server, router } = await renderApp({ url: '/projects' });
    const id = Object.keys(server.world.projects).sort()[0]!;
    await waitFor(() => expect(row(id)).not.toBeNull());

    await user.click(within(row(id)!).getByText(/ open$/));
    const dialog = within(
      await screen.findByRole('dialog', { name: server.world.projects[id]!.name }),
    );
    expect(router.state.location.search).toBe(`?detail=${id}`);
    // The dialog reads the row's facts: the same worktree count as the list.
    expect(dialog.getByText(within(row(id)!).getByText(/ open$/).textContent!)).toBeInTheDocument();

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(router.state.location.search).toBe('');
  });

  it('sets a project up from its detail dialog', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp({ url: '/projects' });
    const id = Object.keys(server.world.projects).sort()[0]!;
    await user.click(await screen.findByRole('button', { name: server.world.projects[id]!.name }));
    const dialog = within(await screen.findByRole('dialog'));

    await user.click(dialog.getByRole('button', { name: 'Set up' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(taskPosts(server)).toEqual([setUpPost(id)]);
  });

  it('shows a failed set-up in the detail dialog, and keeps it open', async () => {
    const user = userEvent.setup();
    const { server, router } = await renderApp({ url: '/projects' });
    const id = Object.keys(server.world.projects).sort()[0]!;
    server.refuse(/POST \/api\/tasks$/, {
      status: 500,
      code: 'internal',
      message: 'The notebook is locked',
    });
    await user.click(await screen.findByRole('button', { name: server.world.projects[id]!.name }));
    const dialog = within(await screen.findByRole('dialog'));

    await user.click(dialog.getByRole('button', { name: 'Set up' }));

    expect(await dialog.findByRole('alert')).toHaveTextContent('The notebook is locked');
    expect(router.state.location.search).toBe(`?detail=${id}`);
  });

  it('says so when the detail names no project', async () => {
    await renderApp({ url: '/projects?detail=nope' });
    const dialog = within(await screen.findByRole('dialog', { name: 'nope' }));
    expect(await dialog.findByText('No project nope')).toBeInTheDocument();
  });

  it('shows the refusal of a project that exists, and keeps the dialog open', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp({ url: '/projects' });
    const existing = Object.keys(server.world.projects)[0]!;
    const dialog = await openAdd(user);

    await user.type(dialog.getByLabelText('Git URL'), `git@github.com:acme/${existing}.git`);
    await user.click(dialog.getByRole('button', { name: 'Add' }));

    expect(await dialog.findByRole('alert')).toHaveTextContent(
      `Project ${existing} already exists`,
    );
  });

  it('shows why a clone failed', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp({ url: '/projects' });
    server.world.operationFaults[faultKey('addProject', 'demo')] = 'Repository not found.';
    const dialog = await openAdd(user);

    await user.type(dialog.getByLabelText('Git URL'), 'git@github.com:acme/demo.git');
    await user.click(dialog.getByRole('button', { name: 'Add' }));

    expect(await dialog.findByRole('alert')).toHaveTextContent(
      'Could not add demo: Repository not found.',
    );
    expect(row('demo')).toBeNull();
  });

  it('offers Create task on a project with work, and it opens New work on the project', async () => {
    const user = userEvent.setup();
    await renderApp({ url: '/projects?detail=northwind' });
    const dialog = within(await screen.findByRole('dialog', { name: 'northwind' }));

    await user.click(await dialog.findByRole('button', { name: 'Create task' }));

    const form = within(await screen.findByRole('dialog', { name: 'New work' }));
    expect(form.getByRole('radio', { name: 'northwind' })).toBeChecked();
  });
});

/** The text of each line of the Welcome dialog's Hosts row. */
const lines = (row: HTMLElement) => [...row.querySelectorAll('span')].map((l) => l.textContent);

describe('the Welcome dialog', () => {
  const welcome = () => screen.queryByRole('dialog', { name: 'Welcome to maelstrom' });

  it('opens itself on a fresh install, and stays shut once closed', async () => {
    const user = userEvent.setup();
    await renderApp({ scenario: 'first-run' });

    const dialog = within(await screen.findByRole('dialog', { name: 'Welcome to maelstrom' }));
    expect(await dialog.findByText('~/Projects')).toBeInTheDocument();
    expect(dialog.getByText('mael, plan-task, planning, watch-pr')).toBeInTheDocument();
    expect(dialog.getByText('~/.maelstrom/plugins/maelstrom/skills')).toBeInTheDocument();
    expect(dialog.getByTestId('welcome-practices')).toHaveTextContent('minnstack');
    expect(dialog.getByText('~/.maelstrom')).toBeInTheDocument();
    expect(dialog.getByTestId('welcome-version')).toHaveTextContent('v0.9.0 (3f2a9c1e7b4d)');
    expect(dialog.getByTestId('welcome-host')).toHaveTextContent('reachable');
    // No `hosts:`: only this server's line. No worktree read yet: no cmux word.
    expect(lines(dialog.getByTestId('welcome-hosts'))).toEqual([
      'monolith (this server) · no SSH: set dev_host',
      'This browser is on monolith',
    ]);
    expect(dialog.getByTestId('welcome-machine')).toHaveTextContent('No samples yet');

    await user.click(dialog.getAllByRole('button', { name: 'Close' }).at(-1)!);
    await waitFor(() => expect(welcome()).toBeNull());
    await user.click(paneItem('Projects'));
    expect(welcome()).toBeNull();
  });

  it('does not open itself while the world has a project, and the logo opens it', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp();
    expect(welcome()).toBeNull();

    await user.click(screen.getByRole('button', { name: 'About maelstrom' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Welcome to maelstrom' }));
    expect(router.state.location.search).toBe('?welcome=1');
    expect(dialog.getByRole('button', { name: 'Add project' })).toBeInTheDocument();
    // The wide bar holds the usage and gates readings: the dialog does not repeat them.
    expect(dialog.queryByTestId('welcome-readings')).toBeNull();

    // The seed's last sample: job 41 uses 212.3% of one core of 8, and 1.2G.
    const now = await dialog.findByTestId('machine-now');
    const chart = (name: string) => within(dialog.getByRole('group', { name }));
    // Each chart's header names the latest figure.
    expect(chart('CPU').getByText('47%')).toBeInTheDocument();
    expect(chart('Memory').getByText('12G')).toBeInTheDocument();
    expect(chart('Temp').getByText('62 °C')).toBeInTheDocument();
    // The memory scale tops out at the window's largest total.
    expect(chart('Memory').getByText('32G')).toBeInTheDocument();
    expect(now).toHaveTextContent('maelstrom-alpha cpu 27% · mem 1.2G');
    expect(now).toHaveTextContent('other cpu 20% · mem 11G');

    // A pointer on one chart moves every header to the oldest sample, and back.
    const cpuPlot = dialog.getByRole('img', { name: 'CPU, last 15 minutes' });
    fireEvent.pointerMove(cpuPlot, { clientX: 0 });
    expect(chart('CPU').getByText('12%')).toBeInTheDocument();
    expect(chart('Memory').getByText('10G')).toBeInTheDocument();
    expect(chart('Temp').getByText('48 °C')).toBeInTheDocument();
    expect(dialog.queryByText('· last 15 min')).toBeNull();
    fireEvent.pointerLeave(cpuPlot);
    expect(chart('CPU').getByText('47%')).toBeInTheDocument();
    expect(dialog.getByText('· last 15 min')).toBeInTheDocument();
  });

  it.each([
    { client: { local: false, host: 'cobalt' }, said: 'This browser is on cobalt' },
    {
      client: { local: false, host: '' },
      said: 'This browser is on no known host, so no cmux links show',
    },
  ])('shows each remote host, and $said', async ({ client, said }) => {
    const user = userEvent.setup();
    const { server } = await renderApp({ scenario: 'remote-host' });
    server.world.client = client;

    await user.click(screen.getByRole('button', { name: 'About maelstrom' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Welcome to maelstrom' }));
    expect(lines(await dialog.findByTestId('welcome-hosts'))).toEqual([
      'monolith (this server) · cmux · SSH',
      expect.stringMatching(/^cobalt · online since .+ · cmux · no SSH: set dev_host$/),
      expect.stringMatching(/^zinc · offline since .+ — Cannot connect to host zinc.ts.net:2772$/),
      'tin · connecting…',
      said,
    ]);
  });

  it('adds the first project, then opens its Project dialog on its paths', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp({ scenario: 'first-run' });
    const dialog = within(await screen.findByRole('dialog', { name: 'Welcome to maelstrom' }));

    await user.click(dialog.getByRole('button', { name: 'Add your first project' }));
    const add = within(await screen.findByRole('dialog', { name: 'Add project' }));
    expect(welcome()).toBeNull();
    await user.type(add.getByLabelText('Git URL'), 'git@github.com:acme/demo.git');
    await user.click(add.getByRole('button', { name: 'Add' }));

    const project = within(await screen.findByRole('dialog', { name: 'demo' }));
    expect(router.state.location.search).toBe('?detail=demo');
    expect(project.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true');
    expect(await project.findByTestId('project-main-path')).toHaveTextContent(
      '~/Projects/demo/_main',
    );
    expect(project.getByTestId('project-worktree-paths')).toHaveTextContent(
      '~/Projects/demo/demo-alpha..zulu',
    );
    // The Welcome dialog does not come back over the new project.
    expect(welcome()).toBeNull();

    // The hand-over replaced Add project, so Back does not reopen it.
    await act(() => router.navigate(-1));
    expect(router.state.location.search).toBe('');
    expect(screen.queryByRole('dialog', { name: 'Add project' })).toBeNull();
  });

  it("switches the Project dialog's tab in the URL, and Back closes the dialog", async () => {
    const user = userEvent.setup();
    const { router } = await renderApp({ url: '/projects' });
    await user.click(await screen.findByRole('button', { name: 'northwind' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'northwind' }));

    await user.click(dialog.getByRole('tab', { name: 'Worktrees' }));
    expect(router.state.location.search).toBe('?detail=northwind&dtab=worktrees');
    expect(dialog.getByTestId('worktree-table')).toBeInTheDocument();

    await act(() => router.navigate(-1));
    expect(router.state.location.search).toBe('');
  });

  /** This server's update row: the one outside each remote host's section. */
  async function openWelcome(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole('button', { name: 'About maelstrom' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Welcome to maelstrom' }));
    const rows = await dialog.findAllByTestId('welcome-update');
    return within(rows.find((row) => !row.closest('section'))!);
  }

  /**
   * The dialog over the `remote-host` scenario: cobalt is online and runs
   * v0.8.0, zinc is not. Live top-level agents: 4 here, 1 on cobalt, 1 on zinc.
   */
  async function openWithRemoteHosts(user: ReturnType<typeof userEvent.setup>) {
    const rendered = await renderApp({ scenario: 'remote-host' });
    const { server } = rendered;
    server.world.remoteSystems.cobalt = {
      ...fakeSystem(),
      version: { tag: 'v0.8.0', commit: '0a1b2c3d4e5f', dirty: false },
    };
    await act(async () => {
      server.change({ kind: 'agent', ids: ['e5b1d8c3'] }, (w) => {
        w.agents['e5b1d8c3'] = { ...w.agents['e5b1d8c3']!, host: 'cobalt' };
      });
    });
    const own = await openWelcome(user);
    const dialog = within(screen.getByRole('dialog', { name: 'Welcome to maelstrom' }));
    const cobalt = within(await dialog.findByRole('region', { name: 'Remote host cobalt' }));
    return { ...rendered, dialog, cobalt, own };
  }

  const updatePosts = (server: { requests: { method: string; path: string }[] }) =>
    server.requests
      .filter((r) => r.method === 'POST' && r.path.endsWith('/self/update'))
      .map((r) => r.path);

  it("shows each remote host's version, charts and state, and upgrades that host alone", async () => {
    const user = userEvent.setup();
    const { server, dialog, cobalt } = await openWithRemoteHosts(user);

    expect(await cobalt.findByText('v0.8.0 (0a1b2c3d4e5f)')).toBeInTheDocument();
    expect(cobalt.getByText('online')).toBeInTheDocument();
    expect(await cobalt.findByRole('group', { name: 'CPU' })).toBeInTheDocument();
    expect(server.sockets.map((s) => s.url)).toContain('/api/hosts/cobalt/machine/metrics/stream');
    const zinc = within(dialog.getByRole('region', { name: 'Remote host zinc' }));
    expect(zinc.getByText(/^offline/)).toBeInTheDocument();
    expect(zinc.queryByTestId('welcome-update')).toBeNull();

    await user.click(cobalt.getByRole('button', { name: 'Upgrade' }));
    expect(
      await cobalt.findByText(
        "The update restarts cobalt's orchestrator and agent daemon. 1 live agent stops. It resumes after the restart.",
      ),
    ).toBeInTheDocument();
    await user.click(cobalt.getByRole('button', { name: 'Upgrade' }));

    expect(await cobalt.findByText('Updating…')).toBeInTheDocument();
    expect(updatePosts(server)).toEqual(['/api/hosts/cobalt/self/update']);
  });

  it('upgrades each remote host, then this server, from the split button', async () => {
    const user = userEvent.setup();
    const { server, own } = await openWithRemoteHosts(user);

    // zinc is offline, so the default names cobalt alone.
    await user.click(await own.findByRole('button', { name: 'More upgrade actions' }));
    expect(screen.getByRole('menuitem', { name: 'Upgrade monolith, cobalt' })).toBeInTheDocument();
    await user.click(screen.getByRole('menuitem', { name: 'Upgrade monolith, cobalt' }));
    expect(
      await own.findByText(
        'The update restarts the orchestrator and the agent daemon on cobalt, then monolith. 5 live agents stop. They resume after the restart.',
      ),
    ).toBeInTheDocument();
    await user.click(own.getByRole('button', { name: 'Upgrade' }));

    expect(await own.findByText('Updating…')).toBeInTheDocument();
    expect(updatePosts(server)).toEqual(['/api/hosts/cobalt/self/update', '/api/self/update']);
  });

  it('upgrades this server only from the menu', async () => {
    const user = userEvent.setup();
    const { server, own } = await openWithRemoteHosts(user);

    await user.click(await own.findByRole('button', { name: 'More upgrade actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Upgrade monolith only' }));
    expect(
      await own.findByText(
        'The update restarts the orchestrator and the agent daemon. 4 live agents stop. They resume after the restart.',
      ),
    ).toBeInTheDocument();
    await user.click(own.getByRole('button', { name: 'Upgrade' }));

    expect(await own.findByText('Updating…')).toBeInTheDocument();
    expect(updatePosts(server)).toEqual(['/api/self/update']);
  });

  it("stops before this server's job when a remote host refuses, and says which", async () => {
    const user = userEvent.setup();
    const { server, own } = await openWithRemoteHosts(user);
    server.refuse(/POST \/api\/hosts\/cobalt\/self\/update/, {
      status: 409,
      code: 'cannot_update',
      message: 'An update is running.',
    });

    await own.findByRole('button', { name: 'More upgrade actions' });
    await user.click(own.getByRole('button', { name: 'Upgrade' }));
    await user.click(own.getByRole('button', { name: 'Upgrade' }));

    expect(await own.findByText('cobalt: An update is running.')).toBeInTheDocument();
    expect(updatePosts(server)).toEqual(['/api/hosts/cobalt/self/update']);
  });

  it('offers this server alone while no remote host can update', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp({ scenario: 'remote-host' });
    server.world.remoteSystems.cobalt = { ...fakeSystem(), canUpdate: false };
    const row = await openWelcome(user);

    expect(row.getByRole('button', { name: 'Upgrade' })).toBeEnabled();
    expect(row.queryByRole('button', { name: 'More upgrade actions' })).toBeNull();
  });

  it('confirms an update with the live agent count, then follows the job through the restart', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    server.world.system.updateChannel = 'main';
    // The last job's record: the new one must replace it before the poll may stop.
    server.world.system.update = {
      state: 'succeeded',
      pid: 1,
      startedAt: 't0',
      finishedAt: 't1',
      fromTag: 'v0.8.0',
      toTag: 'v0.9.0',
      exitCode: 0,
      log: '/Users/dev/.maelstrom/logs/update.log',
    };
    // One exited agent, so the count is not every agent.
    await act(async () => {
      server.change({ kind: 'agent', ids: ['d9a4c7f1'] }, (w) => {
        w.agents['d9a4c7f1'] = { ...w.agents['d9a4c7f1']!, state: 'exited', exitCode: 0 };
      });
    });
    const row = await openWelcome(user);
    expect(row.getByText('from the main channel')).toBeInTheDocument();

    await user.click(row.getByRole('button', { name: 'Upgrade' }));
    expect(
      await row.findByText(/^The update restarts .* 5 live agents stop\./),
    ).toBeInTheDocument();
    await user.click(row.getByRole('button', { name: 'Upgrade' }));

    // The server answered, but the job has not written its record yet.
    expect(await row.findByText('Updating…')).toBeInTheDocument();
    // The orchestrator restarts: a poll fails, and the dialog keeps its body.
    const reads = () => server.requests.filter((r) => r.path === '/api/system').length;
    const before = reads();
    server.refuse(/GET \/api\/system/, { status: 502, code: 'unavailable' });
    await waitFor(() => expect(reads()).toBeGreaterThan(before), { timeout: 5000 });
    expect(row.getByText('Updating…')).toBeInTheDocument();
    expect(screen.queryByText(/Could not read the install/)).toBeNull();

    server.allow();
    server.world.system.update = {
      ...server.world.system.update,
      pid: 4242,
      startedAt: 't2',
      fromTag: 'v0.9.0',
      toTag: 'v1.0.0',
    };
    expect(await row.findByText('Updated to v1.0.0', {}, { timeout: 5000 })).toBeInTheDocument();
    // The page still runs the old bundle.
    expect(row.getByRole('button', { name: 'Reload' })).toBeInTheDocument();
  });

  it('shows why the server refused to start the job', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    server.refuse(/POST \/api\/self\/update/, {
      status: 409,
      code: 'cannot_update',
      message: 'An update is running.',
    });
    const row = await openWelcome(user);

    await user.click(row.getByRole('button', { name: 'Upgrade' }));
    await user.click(row.getByRole('button', { name: 'Upgrade' }));

    expect(await row.findByText('An update is running.')).toBeInTheDocument();
    expect(row.queryByText('Updating…')).toBeNull();
  });

  it('cancels the confirm without starting a job', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    const row = await openWelcome(user);

    await user.click(row.getByRole('button', { name: 'Upgrade' }));
    await user.click(row.getByRole('button', { name: 'Cancel' }));

    expect(row.getByRole('button', { name: 'Upgrade' })).toBeInTheDocument();
    expect(server.world.system.update).toBeNull();
  });

  it.each([
    [{ state: 'succeeded', fromTag: 'v1', toTag: 'v1', exitCode: 0 }, 'Already up to date (v1)'],
    [{ state: 'succeeded', fromTag: 'v1', toTag: 'v2', exitCode: 0 }, 'Updated to v2'],
    [
      { state: 'failed', exitCode: 2 },
      'The last update failed (exit 2). The log is ~/.maelstrom/logs/update.log.',
    ],
    [
      { state: 'interrupted' },
      'The last update stopped before it ended. The log is ~/.maelstrom/logs/update.log.',
    ],
  ] as const)('shows the last job %j and offers the update again', async (fields, words) => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    server.world.system.update = {
      pid: 1,
      startedAt: 't0',
      finishedAt: 't1',
      fromTag: 'v1',
      toTag: 'v1',
      exitCode: null,
      log: '/Users/dev/.maelstrom/logs/update.log',
      ...fields,
    };
    const row = await openWelcome(user);

    expect(screen.getByTestId('welcome-update')).toHaveTextContent(words);
    expect(row.getByRole('button', { name: 'Upgrade' })).toBeEnabled();
    // A job this page did not start: the page already runs its bundle.
    expect(row.queryByRole('button', { name: 'Reload' })).toBeNull();
  });

  it('disables the upgrade on a development build', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    server.world.system.canUpdate = false;
    const row = await openWelcome(user);

    expect(row.getByRole('button', { name: 'Upgrade' })).toBeDisabled();
    expect(row.getByText('development build')).toBeInTheDocument();
  });

  it('says when the version is a development build and the host does not answer', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    // Nothing has read the install yet: only the Welcome dialog asks for it.
    server.world.system.version = null;
    await act(async () => {
      server.change({ kind: 'host', ids: ['agent-host'] }, (world) => {
        world.host = { ...world.host!, reachable: false };
      });
    });

    await user.click(screen.getByRole('button', { name: 'About maelstrom' }));

    const dialog = within(await screen.findByRole('dialog', { name: 'Welcome to maelstrom' }));
    expect(await dialog.findByText('development build')).toBeInTheDocument();
    await waitFor(() =>
      expect(dialog.getByTestId('welcome-host')).toHaveTextContent('not reachable'),
    );
  });
});
