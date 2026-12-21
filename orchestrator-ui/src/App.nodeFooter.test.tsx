import { act } from 'react';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { WorktreeService } from './protocol/entities';
import type { FakeServer } from './fake/fakeServer';
import { renderApp } from './test/renderApp';

const service = (name: string, running: boolean, url = ''): WorktreeService => ({
  name,
  optional: false,
  running,
  url,
});

/** Give the worktree of MAEL-40.1 these services, and no gate. */
function setServices(server: FakeServer, services: WorktreeService[]) {
  act(() => {
    server.change({ kind: 'worktree', ids: ['maelstrom-bravo'] }, (world) => {
      const worktree = world.worktrees['maelstrom-bravo']!;
      worktree.env = { state: 'partial', services };
      worktree.gate = null;
    });
  });
}

const node = () => document.querySelector<HTMLElement>('[data-task-id="MAEL-40.1"]')!;
const footer = () => within(node()).queryByTestId('node-footer');

describe('the node card footer', () => {
  it('counts the running web-facing services, and names every running service', async () => {
    const { server } = await renderApp();
    setServices(server, [
      service('web', true, 'http://localhost:4210'),
      service('api', true),
      service('ladle', true, 'http://localhost:4212'),
      service('site', false, 'http://localhost:4213'),
    ]);
    const lozenge = await within(node()).findByRole('link', {
      name: 'dev env running: web, api, ladle, open the dev env',
    });
    expect(lozenge).toHaveTextContent(/^dev env2$/);
  });

  it('shows no count for one web-facing service beside a back-end one', async () => {
    const { server } = await renderApp();
    setServices(server, [service('web', true, 'http://localhost:4210'), service('api', true)]);
    const lozenge = await within(node()).findByRole('link', {
      name: 'dev env running: web, api, open the dev env',
    });
    expect(lozenge).toHaveTextContent(/^dev env$/);
  });

  it('is absent when no service runs and no gate job is there', async () => {
    const { server } = await renderApp();
    setServices(server, [service('web', true)]);
    await waitFor(() => expect(footer()).toHaveTextContent(/^dev env$/));
    setServices(server, [service('web', false)]);
    await waitFor(() => expect(footer()).toBeNull());
  });

  it('opens the dev env tab of the first web-facing service', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    setServices(server, [service('api', true), service('web', true, 'http://localhost:4210')]);
    await user.click(await within(node()).findByRole('link', { name: /^dev env running/ }));
    expect(await screen.findByRole('tab', { name: /web/, selected: true })).toBeInTheDocument();
  });

  it('is not a control, and has no count, when no service is web-facing', async () => {
    const { server } = await renderApp();
    setServices(server, [service('api', true), service('orchestrator', true)]);
    await waitFor(() => expect(footer()).toHaveTextContent(/^dev env$/));
    expect(within(footer()!).queryByRole('link')).toBeNull();
  });

  it.each(['kanban', 'list'])('shows on a stopped node of the %s', async (mode) => {
    await renderApp({ scenario: 'every-state', url: `/desk/${mode}` });
    const title = await screen.findByText('Stopped, and finished');
    const row = title.closest<HTMLElement>('[data-task-id]')!;
    expect(within(row).getByLabelText(/^dev env running: web, orchestrator/)).toBeInTheDocument();
  });
});
