import { describe, expect, it } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import {
  openSession,
  stripKeys,
  tabBody,
  tabStrip,
  worktreeBox,
  worktreeRow,
} from './test/appHelpers';
import { renderApp } from './test/renderApp';

/** NORT-12's agent runs in delta, where `web` runs and `ladle` is stopped. */
const WEB_TAB = 'devenv:northwind-delta:web';
const DELTA_SESSION = 'session:e5b1d8c3';
const DELTA_CHANGES = 'changes:northwind-delta';

/** Pick an item of the worktree bar's menu. */
async function fromBarMenu(user: UserEvent, name: string) {
  await user.click(
    within(screen.getByTestId('worktree-bar')).getByRole('button', { name: 'Worktree actions' }),
  );
  await user.click(screen.getByRole('menuitem', { name }));
}

/** Open delta's `web` from the Worktree card of delta's box: web is the one tab. */
async function openWeb(user: UserEvent) {
  fireEvent.click(within(worktreeBox('northwind-delta')!).getByRole('button'));
  await user.click(
    within(screen.getByRole('dialog', { name: /^Worktree northwind delta/ })).getByRole('link', {
      name: 'Dev env',
    }),
  );
}

/** Open NORT-12's card, then its session and, from the worktree bar, delta's `web`: web is active. */
async function openSessionAndWeb(user: UserEvent) {
  await openSession(user, 'NORT-12');
  await fromBarMenu(user, 'Open the dev env');
}

/** The body's half on `side`, or null when that half is not showing. */
const half = (side: 'left' | 'right') =>
  tabBody().querySelector<HTMLElement>(`[data-side="${side}"]:not([hidden])`);

const tab = (key: string) => tabStrip().querySelector<HTMLElement>(`[data-tab-key="${key}"]`)!;

async function shiftClick(user: UserEvent, key: string) {
  await user.keyboard('{Shift>}');
  await user.click(tab(key));
  await user.keyboard('{/Shift}');
}

describe('a dev env tab', () => {
  it("opens a running service in its worktree's group, framed", async () => {
    const user = userEvent.setup();
    await renderApp();
    await openWeb(user);

    expect(stripKeys()).toEqual([WEB_TAB]);
    expect(worktreeRow('northwind delta')).toHaveAttribute('aria-selected', 'true');
    const frame = within(tabBody()).getByTitle('delta web');
    expect(frame.tagName).toBe('IFRAME');
    expect(frame).toHaveAttribute('src', 'http://localhost:4210');
    expect(within(tabBody()).getByRole('link', { name: /localhost:4210/ })).toHaveAttribute(
      'target',
      '_blank',
    );
  });

  it('keeps its frame mounted while another tab is in view', async () => {
    const user = userEvent.setup();
    await renderApp();
    await openWeb(user);
    const frame = within(tabBody()).getByTitle('delta web');

    await openSession(user, 'NORT-12');
    expect(screen.getByTestId('session-tab')).toBeInTheDocument();
    expect(frame).toBeInTheDocument();
    expect(frame.closest('[hidden]')).not.toBeNull();

    await user.click(tab(WEB_TAB));
    expect(within(tabBody()).getByTitle('delta web')).toBe(frame);
    expect(frame.closest('[hidden]')).toBeNull();
  });

  it('offers to start a stopped service, and draws no frame', async () => {
    const user = userEvent.setup();
    await renderApp();
    await openWeb(user);
    await fromBarMenu(user, 'Stop the env');

    await waitFor(() => expect(tabBody()).toHaveTextContent('web is not running.'));
    expect(within(tabBody()).queryByTitle('delta web')).toBeNull();
    expect(within(tabBody()).getByRole('button', { name: 'Start env' })).toBeInTheDocument();
  });

  it('stays a link out of the app on the narrow layout', async () => {
    const user = userEvent.setup();
    await renderApp({ viewport: 'narrow' });
    await user.click(screen.getByRole('link', { name: /Rotate auth tokens/ }));
    await user.click(
      within(screen.getByTestId('worktree-bar')).getByRole('button', { name: 'Worktree actions' }),
    );
    const link = screen.getByRole('menuitem', { name: 'Open the dev env' });
    expect(link).toHaveAttribute('href', 'http://localhost:4210');
    expect(link).toHaveAttribute('target', '_blank');
  });
});

describe('a split tab', () => {
  it('shows beside the active tab after a shift-click, and leaves after another', async () => {
    const user = userEvent.setup();
    await renderApp();
    await openSessionAndWeb(user);
    const frame = within(tabBody()).getByTitle('delta web');

    await shiftClick(user, WEB_TAB);
    expect(within(half('left')!).getByTestId('session-tab')).toBeInTheDocument();
    // The same frame, moved: a move between halves does not reload the app.
    expect(within(half('right')!).getByTitle('delta web')).toBe(frame);
    expect(tab(WEB_TAB)).toHaveAttribute('data-split');
    expect(tab(WEB_TAB)).toHaveAttribute('aria-selected', 'true');
    expect(tab(DELTA_SESSION)).toHaveAttribute('aria-selected', 'true');

    await shiftClick(user, WEB_TAB);
    expect(half('right')).toBeNull();
    expect(within(half('left')!).getByTestId('session-tab')).toBeInTheDocument();
  });

  it('does not split a lone tab', async () => {
    const user = userEvent.setup();
    await renderApp();
    await openWeb(user);

    await shiftClick(user, WEB_TAB);
    expect(half('right')).toBeNull();
    expect(tab(WEB_TAB)).not.toHaveAttribute('data-split');
  });

  it('splits an inactive tab beside the active one, and a second replaces the first', async () => {
    const user = userEvent.setup();
    await renderApp();
    await openSessionAndWeb(user);
    await user.click(
      within(screen.getByTestId('worktree-bar')).getByRole('link', { name: /^Changes/ }),
    );
    await user.click(tab(WEB_TAB));

    await shiftClick(user, DELTA_SESSION);
    expect(within(half('left')!).getByTitle('delta web')).toBeInTheDocument();
    expect(within(half('right')!).getByTestId('session-tab')).toBeInTheDocument();

    await shiftClick(user, DELTA_CHANGES);
    expect(tab(DELTA_CHANGES)).toHaveAttribute('data-split');
    expect(tab(DELTA_SESSION)).not.toHaveAttribute('data-split');
    expect(within(half('left')!).getByTitle('delta web')).toBeInTheDocument();
    expect(within(half('right')!).queryByTestId('session-tab')).toBeNull();
  });

  it('stays put on a click, and ends when a link opens it', async () => {
    const user = userEvent.setup();
    await renderApp();
    await openSessionAndWeb(user);
    await shiftClick(user, WEB_TAB);

    await user.click(tab(WEB_TAB));
    expect(within(half('left')!).getByTestId('session-tab')).toBeInTheDocument();
    expect(within(half('right')!).getByTitle('delta web')).toBeInTheDocument();

    await fromBarMenu(user, 'Open the dev env');
    expect(half('right')).toBeNull();
    expect(within(half('left')!).getByTitle('delta web')).toBeInTheDocument();
  });

  it('belongs to its worktree group, and returns with it', async () => {
    const user = userEvent.setup();
    await renderApp();
    await openSession(user, 'NORT-7');
    await openSessionAndWeb(user);
    tab(WEB_TAB).focus();
    await user.keyboard('{Shift>}{Enter}{/Shift}');
    expect(half('right')).not.toBeNull();

    await user.click(worktreeRow('northwind alpha'));
    expect(half('right')).toBeNull();
    await user.click(worktreeRow('northwind delta'));
    expect(within(half('left')!).getByTestId('session-tab')).toBeInTheDocument();
    expect(within(half('right')!).getByTitle('delta web')).toBeInTheDocument();
  });

  it('ends when the split tab closes', async () => {
    const user = userEvent.setup();
    await renderApp();
    await openSessionAndWeb(user);
    await shiftClick(user, WEB_TAB);

    await user.click(within(tab(WEB_TAB)).getByRole('button', { name: /^Close/ }));
    expect(stripKeys()).toEqual([DELTA_SESSION]);
    expect(half('right')).toBeNull();
    expect(within(half('left')!).getByTestId('session-tab')).toBeInTheDocument();
  });
});

describe('the live feedback switches', () => {
  // Named by the param's label: the UI names no param.
  const jigSwitch = () => within(tabBody()).queryByRole('switch', { name: 'Jig' });
  const DELTA = 'northwind-delta';

  async function openWebTab() {
    const user = userEvent.setup();
    const { server } = await renderApp();
    await openWeb(user);
    return { user, server };
  }

  it('flips a param of the service through the server', async () => {
    const { user } = await openWebTab();
    expect(jigSwitch()).toHaveAttribute('aria-checked', 'false');

    await user.click(jigSwitch()!);
    await waitFor(() => expect(jigSwitch()).toHaveAttribute('aria-checked', 'true'));

    await user.click(jigSwitch()!);
    await waitFor(() => expect(jigSwitch()).toHaveAttribute('aria-checked', 'false'));
  });

  it('draws none for a service that exposes no params', async () => {
    const { server } = await openWebTab();
    expect(jigSwitch()).not.toBeNull();

    server.change({ kind: 'worktree', ids: [DELTA] }, (w) => {
      w.worktrees[DELTA]!.liveFeedback = [{ service: 'web', params: {} }];
    });

    await waitFor(() => expect(jigSwitch()).toBeNull());
  });

  it('draws none with no agent in the worktree to hear a change', async () => {
    const { server } = await openWebTab();
    expect(jigSwitch()).not.toBeNull();

    server.change({ kind: 'agent', ids: ['e5b1d8c3'] }, (w) => {
      w.agents['e5b1d8c3']!.state = 'exited';
    });

    await waitFor(() => expect(jigSwitch()).toBeNull());
  });
});
