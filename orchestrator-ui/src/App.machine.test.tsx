import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { renderApp } from './test/renderApp';

type Opts = Parameters<typeof renderApp>[0];

/** The About box, open, on a host's row. */
async function openHost(user: UserEvent, host: string, opts?: Opts) {
  const rendered = await renderApp(opts);
  await user.click(screen.getByRole('button', { name: 'About maelstrom' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'About maelstrom' }));
  const row = within(await dialog.findByTestId(`about-host-${host}`));
  return { ...rendered, dialog, row };
}

const rowNames = (row: ReturnType<typeof within>) =>
  row.getAllByTestId('usage-row').map((r: HTMLElement) => r.querySelector('[title]')!.textContent);

describe('the machine usage of a host row', () => {
  it('shows the ten largest rows, and Show all shows the rest', async () => {
    const user = userEvent.setup();
    const { row } = await openHost(user, 'monolith');
    expect(row.queryByTestId('machine-usage')).toBeNull();

    await user.click(row.getByRole('button', { name: 'monolith', expanded: false }));
    const usage = await row.findByTestId('machine-usage');
    // Rows of 280% and 40% more, over 8 cores.
    expect(usage).toHaveTextContent('CPU 40% · Memory 24G of 32G · Load 6.5 on 8 cores');
    expect(usage).toHaveTextContent('Not attributed0.4 cores');
    expect(rowNames(row)).toHaveLength(10);
    expect(rowNames(row).slice(0, 5)).toEqual([
      'northwind/alpha',
      'northwind/bravo',
      'Outside: chrome',
      'northwind shared',
      'Left behind: chrome',
    ]);

    await user.click(row.getByRole('button', { name: 'Show all 12' }));
    expect(rowNames(row)).toHaveLength(12);

    await user.click(row.getByRole('button', { name: 'monolith', expanded: true }));
    expect(row.queryByTestId('machine-usage')).toBeNull();
  });

  it('opens a row to its parts and its largest processes', async () => {
    const user = userEvent.setup();
    const { row } = await openHost(user, 'monolith');
    await user.click(row.getByRole('button', { name: 'monolith' }));
    await user.click(await row.findByRole('button', { name: /^northwind\/alpha/ }));

    const words = (list: string) =>
      within(row.getByRole('list', { name: list }))
        .getAllByRole('listitem')
        .map((item) => item.textContent);
    expect(words('Parts of northwind/alpha')).toEqual([
      'Dev services1.4 cores4.5G',
      'Agent a3f8c2d10.2 cores1.0G',
      'Gate job 410.5 cores512M',
    ]);
    expect(words('Processes of northwind/alpha')[0]).toBe('node vite.js0.9 cores2.0G');
  });

  it("reads a remote host's own usage, and an offline host has none to expand", async () => {
    const user = userEvent.setup();
    const { row, dialog, server } = await openHost(user, 'cobalt', { scenario: 'remote-host' });
    await user.click(row.getByRole('button', { name: 'cobalt' }));

    expect(await row.findByTestId('machine-usage')).toBeInTheDocument();
    expect(server.requests.map((r) => r.path)).toContain('/api/hosts/cobalt/machine/usage');
    const zinc = within(dialog.getByTestId('about-host-zinc'));
    expect(zinc.queryByRole('button')).toBeNull();
  });

  it.each([
    { how: 'has no reading', gives: { machineUsage: null }, refuse: [] },
    {
      how: 'has no such route',
      gives: {},
      refuse: [
        {
          route: /\/machine\/usage$/,
          error: { status: 404, code: 'unknown_id', message: 'No route' },
        },
      ],
    },
  ])('says so for a host that $how', async ({ gives, refuse }) => {
    const user = userEvent.setup();
    const { row, server } = await openHost(user, 'monolith', { refuse } as Opts);
    Object.assign(server, gives);
    await user.click(row.getByRole('button', { name: 'monolith' }));

    expect(await row.findByText('This host gives no machine usage.')).toBeInTheDocument();
  });

  it("opens from the usage popout's Machine line, on this server's row only that once", async () => {
    const user = userEvent.setup();
    await renderApp();
    const topBar = within(screen.getByTestId('top-bar'));
    await user.click(topBar.getByRole('button', { name: /limit|Usage/ }));
    await user.click(screen.getByRole('menuitem', { name: /^Machine/ }));
    const box = () => screen.findByRole('dialog', { name: 'About maelstrom' });
    expect(await within(await box()).findByTestId('machine-usage')).toBeInTheDocument();

    await user.click(within(await box()).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByTestId('machine-usage')).toBeNull());
    await user.click(screen.getByRole('button', { name: 'About maelstrom' }));
    expect(within(await box()).getByTestId('about-hosts')).toBeInTheDocument();
    expect(screen.queryByTestId('machine-usage')).toBeNull();
  });
});
