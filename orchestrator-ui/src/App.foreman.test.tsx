import { describe, expect, it } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { makeAgent } from './fake/fixtures';
import type { FakeServer } from './fake/fakeServer';
import { paneItem, tabStrip } from './test/appHelpers';
import { renderApp } from './test/renderApp';

describe('the Foreman tab', () => {
  const pane = () => within(screen.getByTestId('foreman-tab'));
  const foremanPosts = (server: FakeServer) =>
    server.requests.filter((r) => r.path === '/api/foreman' && r.method === 'POST');
  const foremanIds = (server: FakeServer) =>
    Object.values(server.world.agents)
      .filter((a) => a.foreman)
      .map((a) => a.id);

  it('starts the foreman, then shows its conversation and a message box, off the canvas', async () => {
    const user = userEvent.setup();
    const { server, router } = await renderApp();
    await user.click(paneItem('Chat'));
    expect(router.state.location.search).toBe('?panel=foreman');

    await user.click(pane().getByRole('button', { name: 'Start the foreman' }));
    await waitFor(() =>
      expect(pane().getByRole('textbox', { name: 'Message to agent' })).toBeInTheDocument(),
    );
    expect(foremanPosts(server)).toHaveLength(1);
    const [id] = foremanIds(server);
    expect(id).toBeDefined();
    // The desk shares the screen, and draws no node for the foreman.
    expect(document.querySelector(`[data-task-id="${id}"]`)).toBeNull();
    expect(pane().queryByRole('button', { name: 'Start the foreman' })).toBeNull();
  });

  it('resumes a foreman that has exited, so its conversation goes on', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp({ url: '/desk/graph?panel=foreman' });
    server.change({ kind: 'agent', ids: ['fm1'] }, (w) => {
      w.agents['fm1'] = makeAgent({
        id: 'fm1',
        state: 'exited',
        taskId: '',
        project: '',
        worktreeId: '',
        foreman: true,
      });
    });

    await user.click(await pane().findByRole('button', { name: 'Resume the foreman' }));
    await waitFor(() => expect(server.world.agents['fm1']!.state).toBe('idle'));
    expect(foremanIds(server)).toEqual(['fm1']);
    await waitFor(() =>
      expect(pane().queryByRole('button', { name: 'Resume the foreman' })).toBeNull(),
    );
  });
});

describe('voice in the Foreman tab', () => {
  it('shows the Voice toggle, and voice in a session tab turns the foreman voice off', async () => {
    const user = userEvent.setup();
    const { server, router } = await renderApp({ url: '/desk/graph?panel=foreman' });
    const pane = () => within(screen.getByTestId('foreman-tab'));
    await user.click(await pane().findByRole('button', { name: 'Start the foreman' }));
    await pane().findByRole('button', { name: 'Voice' });

    // A free agent of no project shares the Foreman tab's group, so the Foreman
    // tab splits beside its session: both views on screen at once.
    server.change({ kind: 'agent', ids: ['free1'] }, (w) => {
      w.agents['free1'] = makeAgent({ id: 'free1', taskId: '', project: '', worktreeId: '' });
    });
    await act(() => router.navigate('/desk/graph?panel=session/free1'));
    const session = within(await screen.findByTestId('session-tab'));
    await user.keyboard('{Shift>}');
    await user.click(tabStrip().querySelector<HTMLElement>('[data-tab-key="foreman"]')!);
    await user.keyboard('{/Shift}');

    const foremanVoice = pane().getByRole('button', { name: 'Voice' });
    await user.click(foremanVoice);
    expect(foremanVoice).toHaveAttribute('aria-pressed', 'true');

    // One mic and one speaker: a second session view takes voice over.
    await user.click(session.getByRole('button', { name: 'Voice' }));
    expect(session.getByRole('button', { name: 'Voice' })).toHaveAttribute('aria-pressed', 'true');
    expect(foremanVoice).toHaveAttribute('aria-pressed', 'false');
  });
});
