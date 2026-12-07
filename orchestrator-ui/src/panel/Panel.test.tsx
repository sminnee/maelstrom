import { describe, expect, it } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { stripKeys, tabStrip, worktreeRow } from '../test/appHelpers';
import { renderApp } from '../test/renderApp';

/** Open the **Tab picker** of the worktree in view, and read inside its menu. */
async function picker(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Open a tab' }));
  return within(screen.getByRole('menu', { name: 'Open a tab' }));
}
const selected = () => within(tabStrip()).getByRole('tab', { selected: true });

describe('the panel tab in the URL', () => {
  it('opens on the tab the URL names', async () => {
    await renderApp({ url: '/desk/graph?panel=session/d9a4c7f1' });
    expect(selected()).toHaveAccessibleName(/NORT-9/);
    expect(screen.getByTestId('session-tab')).toBeInTheDocument();
  });

  it('links a tab at its URL, and Back returns to the tab before', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp({ url: '/desk/graph?panel=session/d9a4c7f1' });
    const menu = await picker(user);
    const changes = menu.getByRole('menuitem', { name: 'Changes' });
    expect(changes).toHaveAttribute('href', '/desk/graph?panel=changes/northwind-bravo');
    await user.click(changes);
    expect(selected()).toHaveAttribute('data-tab-key', 'changes:northwind-bravo');
    await act(() => router.navigate(-1));
    expect(selected()).toHaveAccessibleName(/NORT-9/);
  });

  it('moves to another tab for a click on it in the strip', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp({ url: '/desk/graph?panel=session/d9a4c7f1' });
    await user.click((await picker(user)).getByRole('menuitem', { name: 'Changes' }));
    await user.click(within(tabStrip()).getByRole('tab', { name: /NORT-9/ }));
    expect(router.state.location.search).toBe('?panel=session/d9a4c7f1');
  });

  it('goes back to the tab that takes over from a closed one, when it is the entry before', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp({ url: '/desk/graph?panel=session/d9a4c7f1' });
    await user.click((await picker(user)).getByRole('menuitem', { name: 'Changes' }));
    await user.click(screen.getByRole('button', { name: 'Close changes northwind-bravo' }));
    await waitFor(() => expect(router.state.location.search).toBe('?panel=session/d9a4c7f1'));
    expect(router.state.historyAction).toBe('POP');
  });

  it('draws the tab as a screen over the card on the narrow layout, and Close closes each', async () => {
    const user = userEvent.setup();
    await renderApp({ viewport: 'narrow', url: '/desk/task/NORT-9?panel=session/d9a4c7f1' });
    expect(screen.getByTestId('session-tab')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(await screen.findByRole('dialog')).toHaveTextContent('Migrate to Postgres 16');
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(await screen.findByTestId('deck-list')).toBeInTheDocument();
  });
});

describe('the open tabs across a refresh', () => {
  it('keeps every open tab, and shows the one the URL names', async () => {
    const { unmount, router } = await renderApp({ url: '/desk/graph?panel=session/d9a4c7f1' });
    await act(() => router.navigate('/desk/graph?panel=session/a1f3c9e2'));
    unmount();
    await renderApp({ url: '/desk?panel=session/d9a4c7f1' });
    // One tab in each worktree: both rows are back, and the strip shows the named one.
    expect(worktreeRow('northwind alpha')).toBeInTheDocument();
    expect(stripKeys()).toEqual(['session:d9a4c7f1']);
    expect(within(tabStrip()).getByRole('tab', { selected: true })).toHaveAccessibleName(/NORT-9/);
  });
});

describe('the tab picker and the task link', () => {
  const bar = () => within(screen.getByTestId('task-bar'));
  /** NORT-7's session, in northwind alpha. */
  const ALPHA = '/desk/graph?panel=session/a1f3c9e2';

  // northwind alpha holds NORT-7, whose agent runs there, and NORT-7.1 on its branch.
  it('opens a tab that is not open, and activates one that is', async () => {
    const user = userEvent.setup();
    await renderApp({ url: ALPHA });

    let menu = await picker(user);
    const session = menu.getByRole('menuitem', { name: /Live/ });
    expect(session).toHaveAttribute('aria-current', 'true');
    await user.click(menu.getByRole('menuitem', { name: /Plan v1/ }));
    expect(screen.getByRole('button', { name: 'Open a tab' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    expect(stripKeys()).toEqual(['session:a1f3c9e2', 'document:doc-nort7-plan']);
    expect(selected()).toHaveAttribute('data-tab-key', 'document:doc-nort7-plan');

    menu = await picker(user);
    await user.click(menu.getByRole('menuitem', { name: /Live/ }));
    expect(stripKeys()).toEqual(['session:a1f3c9e2', 'document:doc-nort7-plan']);
    expect(selected()).toHaveAttribute('data-tab-key', 'session:a1f3c9e2');
  });

  it('groups its menu as Documents, Sessions and Worktree, with the changes and the dev env', async () => {
    const user = userEvent.setup();
    // northwind delta holds NORT-12, its documents, and a running web service.
    await renderApp({ url: '/desk/graph?panel=session/e5b1d8c3' });
    const menu = await picker(user);
    expect(menu.getAllByRole('group').map((g) => g.getAttribute('aria-label'))).toEqual([
      'Documents',
      'Sessions',
      'Worktree',
    ]);
    const worktree = within(menu.getByRole('group', { name: 'Worktree' }));
    expect(worktree.getAllByRole('menuitem').map((i) => i.textContent)).toEqual([
      'Changes',
      'Dev env',
    ]);
    await user.click(worktree.getByRole('menuitem', { name: 'Dev env' }));
    expect(selected()).toHaveAttribute('data-tab-key', 'devenv:northwind-delta:web');
  });

  it('opens the task dialog from the one task in the bar', async () => {
    const user = userEvent.setup();
    // northwind delta holds NORT-12 alone.
    const { router } = await renderApp({ url: '/desk/graph?panel=session/e5b1d8c3' });
    await user.click(bar().getByRole('button', { name: /NORT-12/ }));
    expect(router.state.location.search).toContain('edit=NORT-12');
  });

  it('opens the chosen task from the menu of several, on a changes tab of a worktree with two tasks', async () => {
    const user = userEvent.setup();
    // A changes tab of a worktree with two tasks has no one node: the bar is the worktree's.
    const { router } = await renderApp({ url: '/desk/graph?panel=changes/northwind-alpha' });
    expect(bar().getByRole('button', { name: 'Worktree actions' })).toBeInTheDocument();
    await user.click(bar().getByRole('button', { name: '2 tasks' }));
    const menu = within(screen.getByRole('menu', { name: '2 tasks' }));
    await user.click(menu.getByRole('menuitem', { name: /Build the order export/ }));
    expect(router.state.location.search).toContain('edit=NORT-7.1');
  });
});

describe('the tab strip', () => {
  it("puts each tab's close button after the label, and closes that tab", async () => {
    const user = userEvent.setup();
    await renderApp({ url: '/desk/graph?panel=session/a1f3c9e2' });
    await user.click((await picker(user)).getByRole('menuitem', { name: /Plan v1/ }));
    const inactive = within(tabStrip()).getByRole('tab', { name: /^NORT-7$/ });
    expect(inactive).toHaveAttribute('aria-selected', 'false');
    const close = within(inactive).getByRole('button', { name: 'Close NORT-7' });
    // The last thing in the tab: after the id and any label, never laid over them.
    expect(inactive.lastElementChild).toBe(close);
    await user.click(close);
    expect(stripKeys()).toEqual(['document:doc-nort7-plan']);
  });
});
