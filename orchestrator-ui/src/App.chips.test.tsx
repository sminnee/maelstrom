import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { act } from 'react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { endTurn } from './fake/moves';
import type { FakeServer } from './fake/fakeServer';
import type { HostUsage } from './protocol/entities';
import { chipCount, expanded, nodeState } from './test/appHelpers';
import { renderApp } from './test/renderApp';

const inAnHour = () => Math.floor(Date.now() / 1000) + 3600;
const inADay = () => Math.floor(Date.now() / 1000) + 86_400;
const usage = (fiveHour: number | null, sevenDay: number | null): HostUsage => ({
  fiveHour: fiveHour === null ? null : { utilization: fiveHour, resetsAt: inAnHour() },
  sevenDay: sevenDay === null ? null : { utilization: sevenDay, resetsAt: inADay() },
  at: new Date().toISOString(),
});

async function report(server: FakeServer, claude: HostUsage | null, codex: HostUsage | null) {
  await act(async () => {
    server.change({ kind: 'host', ids: ['agent-host'] }, (world) => {
      world.host = { ...world.host!, usage: claude, codexUsage: codex };
    });
  });
}

/** The top bar's usage reading. */
const reading = () =>
  within(screen.getByTestId('top-bar')).getByRole('button', { name: /limit|Usage/ });

/** Open the reading's popout, and read its lines as `[group, label, value]`. */
async function popout(user: UserEvent) {
  await user.click(reading());
  const menu = screen.getByRole('menu', { name: reading().getAttribute('aria-label')! });
  const lines = within(menu)
    .queryAllByTestId('reading-line')
    .map((line) => [
      line.closest('[role="group"]')!.getAttribute('aria-label'),
      ...[...line.children].map((c) => c.textContent),
    ]);
  return { menu: within(menu), lines };
}

describe('the usage reading', () => {
  it('reads no figure until the host has a reading', async () => {
    await renderApp();
    expect(reading()).toHaveAccessibleName('Usage: no reading yet');
    expect(reading()).toHaveTextContent('–');
  });

  it('reads the week of the Claude account in the bar, and the 5 h window and GPT in its popout', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    await report(server, usage(0.07, 0.24), usage(0.5, 0.31));
    await waitFor(() => expect(reading()).toHaveTextContent('24%'));
    expect(reading()).toHaveAccessibleName(/^7-day limit: 24% consumed/);
    const { lines } = await popout(user);
    // A Week line reads the spend against the share the schedule allows by now.
    expect(lines.filter(([group]) => group !== 'Work')).toEqual([
      ['Claude', 'Week', expect.stringMatching(/^24% vs \d+%$/)],
      ['Claude', '5 h window', '7%'],
      ['GPT', 'Week', expect.stringMatching(/^31% vs \d+%$/)],
      ['GPT', '5 h window', '50%'],
    ]);
  });

  it('draws a reading whose window has reset quiet, however far ahead of pace it was', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    const resetAt = Math.floor(Date.now() / 1000) - 60;
    await report(
      server,
      {
        fiveHour: { utilization: 0.97, resetsAt: resetAt },
        sevenDay: { utilization: 0.99, resetsAt: resetAt },
        at: new Date().toISOString(),
      },
      null,
    );
    await waitFor(() => expect(reading()).toHaveTextContent('99%'));
    expect(reading().querySelector('[data-tone]')).toHaveAttribute('data-tone', 'quiet');
    const { menu } = await popout(user);
    const claude = within(menu.getByRole('group', { name: 'Claude' }));
    const tones = claude
      .getAllByTestId('reading-line')
      .map((line) => line.lastElementChild!.getAttribute('data-tone'));
    expect(tones).toEqual(['quiet', 'quiet']);
  });

  it('counts the agents that are working over those that are open, and the gate jobs', async () => {
    const user = userEvent.setup();
    await renderApp();
    // The seed is deterministic: six top-level agents, four of them mid-turn, and two running
    // gate jobs of three.
    await waitFor(() => expect(screen.getAllByTestId('task-node').length).toBeGreaterThan(0));
    const { lines } = await popout(user);
    expect(lines).toEqual([
      ['Work', 'Agents', '4 of 6 working'],
      ['Work', 'Gates', '2 of 3 running'],
      ['Work', 'Machine', 'What uses it'],
    ]);
  });

  it.each([
    { group: 'Claude', dialog: '7-day limit', spent: '24%' },
    { group: 'GPT', dialog: 'Codex 7-day limit', spent: '31%' },
  ])('opens the Budget chart on its own account from the $group Week line', async (row) => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    await report(server, usage(null, 0.24), usage(null, 0.31));
    await waitFor(() => expect(reading()).toHaveTextContent('24%'));
    const { menu } = await popout(user);
    expect(menu.queryByRole('menuitem', { name: /budget/i })).toBeNull();
    const group = within(menu.getByRole('group', { name: row.group }));
    await user.click(group.getByRole('menuitem', { name: /^Week/ }));
    const dialog = screen.getByRole('dialog', { name: row.dialog });
    expect(dialog).toHaveTextContent(
      new RegExp(`^${row.dialog}.*${row.spent} spent, \\d+% budgeted by now`),
    );
  });
});

describe('the attention tag', () => {
  it('expands the next node that needs the user, cycling on each click', async () => {
    const user = userEvent.setup();
    await renderApp();
    const tag = screen.getByTestId('attention-chip');
    const seen: (string | null)[] = [];
    for (let i = 0; i < 3; i++) {
      await user.click(tag);
      seen.push(expanded().getAttribute('aria-label'));
    }
    // The rank, not the age: by raisedAt alone the question would come first.
    // Plan review, then document review, then question.
    expect(seen).toEqual([
      'Plan the order export',
      'Rotate auth tokens',
      'Shape the orchestrator UI',
    ]);
  });

  it('brings the desk in front of a panel that covers it on the medium layout', async () => {
    const user = userEvent.setup();
    await renderApp({ viewport: 'medium', url: '/desk/graph?panel=session/d9a4c7f1' });
    expect(screen.queryByTestId('canvas')).not.toBeInTheDocument();
    await user.click(screen.getByTestId('attention-chip'));
    expect(screen.getByTestId('canvas')).toBeInTheDocument();
    expect(expanded()).toHaveAccessibleName('Plan the order export');
  });

  /** The nodes that wait on the user's answer to an ask, by id. */
  const asks = () =>
    Array.from(document.querySelectorAll('[data-testid="task-node"][data-state="needs-attention"]'))
      .map((n) => n.getAttribute('data-task-id'))
      .sort();

  it('reads "N need you" for the nodes that wait', async () => {
    await renderApp();
    expect(asks()).toEqual(['MAEL-52', 'NORT-12', 'NORT-7']);
    expect(screen.getByTestId('attention-count')).toHaveTextContent(/^3 need you$/);
  });

  it('counts only the nodes the filter draws', async () => {
    await renderApp({ url: '/desk/graph?project=maelstrom' });
    expect(asks()).toEqual(['MAEL-52']);
    expect(screen.getByTestId('attention-count')).toHaveTextContent(/^1 needs you$/);
  });

  it('hides at 0', async () => {
    // The agent status filter draws no waiting agent.
    await renderApp({ url: '/desk/graph?agents=planned' });
    expect(asks()).toEqual([]);
    expect(screen.queryByTestId('attention-chip')).toBeNull();
  });

  it('counts an unanswered agent with the asks, and goes to one when no ask is open', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    expect(chipCount()).toBe(3);

    act(() => endTurn(server));
    await waitFor(() => expect(nodeState('MAEL-40.1')).toBe('unanswered'));
    expect(chipCount()).toBe(4);

    // Every open ask is cleared, so the unanswered node is all the tag holds.
    act(() => {
      server.change({ kind: 'attention', ids: [] }, (w) => {
        for (const item of Object.values(w.attention)) item.clearedAt = '2026-09-01T00:00:00Z';
      });
    });
    await waitFor(() => expect(chipCount()).toBe(1));
    expect(screen.getByTestId('attention-count')).toHaveTextContent(/^1 needs you$/);
    await user.click(screen.getByTestId('attention-chip'));
    expect(expanded()).toHaveAccessibleName('Restamp the index on HEAD change');
  });

  it('leaves out a node whose agent exited nonzero, and never lands on it', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    // NORT-7 holds the top-ranked item, so the old reading went there first.
    act(() => {
      server.change({ kind: 'agent', ids: ['a1f3c9e2'] }, (w) => {
        w.agents['a1f3c9e2'] = { ...w.agents['a1f3c9e2']!, state: 'exited', exitCode: 1 };
      });
    });
    await waitFor(() => expect(asks()).toEqual(['MAEL-52', 'NORT-12']));
    expect(chipCount()).toBe(2);

    const seen: (string | null)[] = [];
    for (let i = 0; i < 3; i++) {
      await user.click(screen.getByTestId('attention-chip'));
      seen.push(expanded().getAttribute('aria-label'));
    }
    expect(seen).toEqual(['Rotate auth tokens', 'Shape the orchestrator UI', 'Rotate auth tokens']);
  });

  it('counts a free agent that waits on the user, and lands on it', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    act(() => {
      server.change({ kind: 'attention', ids: ['att-free-plan'] }, (w) => {
        w.attention['att-free-plan'] = {
          id: 'att-free-plan',
          kind: 'plan_review',
          agentId: 'f2c6a9d4',
          taskId: null,
          documentId: null,
          requestId: 'req-free-plan',
          summary: 'Plan awaiting review',
          // Older than NORT-7's plan review, so it ranks first.
          raisedAt: '2000-01-01T00:00:00Z',
          clearedAt: null,
        };
      });
    });
    await waitFor(() => expect(asks()).toContain('f2c6a9d4'));
    expect(chipCount()).toBe(4);

    await user.click(screen.getByTestId('attention-chip'));
    expect(expanded()).toHaveAccessibleName('bravo · feat/task-index');
  });
});
