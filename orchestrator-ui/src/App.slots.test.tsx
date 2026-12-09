import { describe, expect, it } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { useAppStore } from './store/store';
import userEvent from '@testing-library/user-event';

import { expanded, tabStrip, paneItem, isShowing, openSession, touchDrag } from './test/appHelpers';
import { clickNode, renderApp, resizeTo, VIEWPORTS } from './test/renderApp';

const item = paneItem;
/** The names of the top bar's pane links, in the order they are drawn. */
const items = () =>
  [...screen.getByRole('navigation', { name: 'Views' }).querySelectorAll('a')].map(
    (a) => a.textContent,
  );
const panel = () => screen.getByTestId('panel');
const panelWidth = () => Number.parseFloat(panel().style.width);
const SESSION = '/desk/graph?panel=session/d9a4c7f1';

/** Open the Changes tab from the Task bar's menu: a plan review names other tools beside. */
async function openBarChanges(user: ReturnType<typeof userEvent.setup>) {
  const bar = within(screen.getByTestId('task-bar'));
  await user.click(bar.getByRole('button', { name: 'More actions' }));
  await user.click(screen.getByRole('menuitem', { name: 'Changes' }));
}

describe('the wide layout: the main view and the panel', () => {
  it('draws the five pane links, the view on the left and the panel on the right', async () => {
    await renderApp({ url: SESSION });
    expect(items()).toEqual(['Desk', 'Tasks', 'Comms', 'Projects', 'Chat']);
    expect(isShowing('Desk')).toBe(true);
    const view = screen.getByTestId('main-view');
    expect(within(view).getByTestId('canvas')).toBeInTheDocument();
    expect(panel()).toBeVisible();
    expect(view.compareDocumentPosition(panel()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('hides the panel while it holds no tab', async () => {
    await renderApp();
    expect(screen.getByTestId('canvas')).toBeInTheDocument();
    expect(panel()).not.toBeVisible();
  });

  it('hides the panel from its hide button, and a panel link shows it again', async () => {
    const user = userEvent.setup();
    await renderApp({ url: SESSION });
    await user.click(within(panel()).getByRole('button', { name: 'Hide the panel' }));
    expect(panel()).not.toBeVisible();
    expect(screen.getByTestId('canvas')).toBeInTheDocument();
    // NORT-7 has an agent, so its state cell links to the session.
    await user.click(item('Tasks'));
    const row = screen.getByTestId('task-list').querySelector('[data-task-id="NORT-7"]');
    await user.click(within(row as HTMLElement).getByRole('link', { name: 'Plan review' }));
    expect(panel()).toBeVisible();
    expect(screen.getByTestId('task-list')).toBeInTheDocument();
    expect(within(tabStrip()).getByRole('tab', { selected: true })).toHaveAccessibleName(/NORT-7/);
  });

  it('keeps the panel beside each view the pane links move to', async () => {
    const user = userEvent.setup();
    await renderApp({ url: SESSION });
    await user.click(item('Tasks'));
    expect(screen.getByTestId('task-list')).toBeInTheDocument();
    expect(panel()).toBeVisible();
    await user.click(item('Comms'));
    expect(screen.getByTestId('comm-list')).toBeInTheDocument();
    expect(panel()).toBeVisible();
  });

  it('opens the panel at half the window, beside a grip', async () => {
    await renderApp({ url: SESSION });
    expect(panelWidth()).toBe(VIEWPORTS.wide / 2);
    expect(screen.getByTestId('grip')).toBeInTheDocument();
  });

  it('keeps the panel at half a wider window, until a drag sets its width', async () => {
    await renderApp({ url: SESSION });
    resizeTo(2400);
    expect(panelWidth()).toBe(1200);
    touchDrag(screen.getByTestId('grip'), {
      from: { x: 1200, y: 0 },
      by: { x: 300 },
      pointerType: 'mouse',
    });
    expect(panelWidth()).toBe(900);
    resizeTo(2000);
    expect(panelWidth()).toBe(900);
  });

  it('moves the panel edge during a drag, and the store takes the width once, on release', async () => {
    await renderApp({ url: SESSION });
    const grip = screen.getByTestId('grip');
    const from = { x: VIEWPORTS.wide / 2, y: 0 };
    touchDrag(grip, { from, by: { x: 200 }, pointerType: 'mouse', release: false });
    await waitFor(() => expect(panelWidth()).toBe(VIEWPORTS.wide / 2 - 200));
    expect(useAppStore.getState().ui.panelWidth).toBeNull();
    fireEvent.pointerUp(grip, { pointerId: 1, pointerType: 'mouse', clientX: from.x + 200 });
    expect(useAppStore.getState().ui.panelWidth).toBe(VIEWPORTS.wide / 2 - 200);
  });

  it('takes the full width for every tab, and "Show the desk" gives the split back', async () => {
    const user = userEvent.setup();
    await renderApp({ url: SESSION });
    clickNode('NORT-7');
    await user.click(within(expanded()).getByRole('link', { name: 'Review the plan' }));
    await user.click(within(panel()).getByRole('button', { name: 'Full width' }));
    expect(screen.getByTestId('document-tab')).toBeVisible();
    expect(screen.queryByTestId('canvas')).not.toBeInTheDocument();
    expect(panel().style.width).toBe('');
    expect(screen.queryByTestId('grip')).toBeNull();
    // Opening a tab does not change the layout.
    await openBarChanges(user);
    expect(screen.queryByTestId('canvas')).not.toBeInTheDocument();
    await user.click(within(panel()).getByRole('button', { name: 'Show the desk' }));
    expect(screen.getByTestId('canvas')).toBeInTheDocument();
    expect(panel()).toBeVisible();
  });

  it('opens a document and the Changes tab beside the desk', async () => {
    const user = userEvent.setup();
    await renderApp({ url: SESSION });
    clickNode('NORT-7');
    await user.click(within(expanded()).getByRole('link', { name: 'Review the plan' }));
    expect(screen.getByTestId('document-tab')).toBeVisible();
    expect(screen.getByTestId('canvas')).toBeInTheDocument();
    expect(panel()).toBeVisible();
    await openBarChanges(user);
    expect(screen.getByTestId('canvas')).toBeInTheDocument();
    expect(panel()).toBeVisible();
  });
});

describe('the medium layout: the view, or the panel over it', () => {
  it('draws the view while no tab is open', async () => {
    await renderApp({ viewport: 'medium' });
    expect(isShowing('Desk')).toBe(true);
    expect(screen.getByTestId('canvas')).toBeInTheDocument();
    expect(panel()).not.toBeVisible();
  });

  it('draws the panel over the view, and "Show the desk" goes back', async () => {
    const user = userEvent.setup();
    await renderApp({ viewport: 'medium' });
    await user.click(item('Tasks'));
    const row = screen.getByTestId('task-list').querySelector('[data-task-id="NORT-7"]');
    await user.click(within(row as HTMLElement).getByRole('link', { name: 'Plan review' }));
    expect(panel()).toBeVisible();
    expect(screen.queryByTestId('task-list')).not.toBeInTheDocument();
    expect(isShowing('Tasks')).toBe(false);
    await user.click(within(panel()).getByRole('button', { name: 'Show the desk' }));
    expect(screen.getByTestId('task-list')).toBeInTheDocument();
    expect(panel()).not.toBeVisible();
  });

  it('brings the view in front of the panel for its pane link', async () => {
    const user = userEvent.setup();
    await renderApp({ viewport: 'medium', url: SESSION });
    expect(panel()).toBeVisible();
    await user.click(item('Desk'));
    expect(screen.getByTestId('canvas')).toBeInTheDocument();
    expect(panel()).not.toBeVisible();
  });

  it('draws the view when Back leaves the panel', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp({ viewport: 'medium' });
    await user.click(item('Chat'));
    expect(panel()).toBeVisible();
    await act(() => router.navigate(-1));
    expect(screen.getByTestId('canvas')).toBeInTheDocument();
    expect(panel()).not.toBeVisible();
  });

  it('sends on Enter, as the wide layout does: a laptop has a hardware keyboard', async () => {
    const user = userEvent.setup();
    await renderApp({ viewport: 'medium' });
    await openSession(user, 'NORT-9');
    const input = screen.getByRole('textbox', { name: 'Message to agent' });
    await user.type(input, 'Prefer the ICU collation.{Enter}');
    expect(await screen.findByText('Prefer the ICU collation.')).toBeInTheDocument();
    expect(input).toHaveValue('');
  });

  it('keeps the panel mounted across a resize from the wide layout and back', async () => {
    await renderApp({ url: SESSION });
    const before = panel();
    resizeTo('medium');
    expect(panel()).toBe(before);
    expect(before).toBeVisible();
    expect(screen.queryByTestId('canvas')).not.toBeInTheDocument();
    resizeTo('wide');
    expect(panel()).toBe(before);
    expect(screen.getByTestId('canvas')).toBeInTheDocument();
  });
});

describe('Chat: the Foreman tab', () => {
  it('opens the Foreman tab first in the panel, and shows the panel', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp({ url: SESSION });
    expect(isShowing('Chat')).toBe(false);
    await user.click(item('Chat'));
    expect(router.state.location.search).toBe('?panel=foreman');
    expect(isShowing('Chat')).toBe(true);
    expect(screen.getByTestId('foreman-tab')).toBeInTheDocument();
    const rows = within(screen.getByRole('tablist', { name: 'Worktrees' })).getAllByRole('tab');
    expect(rows[0]).toHaveAccessibleName('Other no worktree');
    expect(within(tabStrip()).getAllByRole('tab')[0]).toHaveAttribute('data-tab-key', 'foreman');
  });

  it('shows the Foreman tab again for Chat once the panel is hidden', async () => {
    const user = userEvent.setup();
    await renderApp({ url: '/desk/graph?panel=foreman' });
    await user.click(within(panel()).getByRole('button', { name: 'Hide the panel' }));
    expect(panel()).not.toBeVisible();
    await user.click(item('Chat'));
    expect(panel()).toBeVisible();
    expect(screen.getByTestId('foreman-tab')).toBeInTheDocument();
  });

  it('redirects /foreman to the desk with the Foreman tab', async () => {
    const { router } = await renderApp({ url: '/foreman' });
    expect(router.state.location.pathname).toBe('/desk/graph');
    expect(router.state.location.search).toBe('?panel=foreman');
    expect(router.state.historyAction).toBe('REPLACE');
    expect(screen.getByTestId('foreman-tab')).toBeInTheDocument();
  });
});

describe('the view in the URL', () => {
  it('opens on the view the path names', async () => {
    await renderApp({ url: '/tasks' });
    expect(screen.getByTestId('task-list')).toBeInTheDocument();
    expect(isShowing('Tasks')).toBe(true);
  });

  it('moves to the view a pane link links to, and Back returns', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp({ viewport: 'medium' });
    expect(item('Comms')).toHaveAttribute('href', '/comms');
    await user.click(item('Comms'));
    expect(router.state.location.pathname).toBe('/comms');
    expect(screen.getByTestId('comm-list')).toBeInTheDocument();
    await act(() => router.navigate(-1));
    expect(router.state.location.pathname).toBe('/desk/graph');
    expect(screen.getByTestId('canvas')).toBeInTheDocument();
  });

  it('draws Needs you at /needs on the wide layout', async () => {
    await renderApp({ url: '/needs' });
    expect(screen.getByTestId('needs-you')).toHaveTextContent('Plan the order export');
  });

  it('moves a path with no screen to the desk', async () => {
    const { router } = await renderApp({ url: '/?panel=session/d9a4c7f1' });
    expect(router.state.location.pathname).toBe('/desk/graph');
    expect(router.state.location.search).toBe('?panel=session/d9a4c7f1');
    expect(router.state.historyAction).toBe('REPLACE');
    expect(screen.getByTestId('canvas')).toBeInTheDocument();
  });

  it('draws the view the path names on the narrow layout', async () => {
    await renderApp({ viewport: 'narrow', url: '/tasks' });
    expect(screen.getByTestId('task-list')).toBeInTheDocument();
  });
});
