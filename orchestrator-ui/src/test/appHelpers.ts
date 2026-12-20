import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { expect, vi } from 'vitest';
import type { UserEvent } from '@testing-library/user-event';
import type { FakeServer } from '../fake/fakeServer';
import { clickNode } from './renderApp';

/**
 * Reading and moving a rendered app, for the `App*.test.tsx` files.
 *
 * These sit beside `renderApp` rather than inside it: `renderApp` mounts the
 * app, and these read the DOM it produced or push the world past it.
 */

/** A pane link of the top bar of the wide and the medium layout: a main view, or Chat. */
export const paneItem = (name: string) =>
  within(screen.getByRole('navigation', { name: 'Views' })).getByRole('link', { name });

/** Open the Filter popout of the view on screen. It builds its options only while open. */
export async function openFilter(user: UserEvent) {
  await user.click(screen.getByRole('button', { name: 'Filter' }));
  return within(screen.getByRole('dialog', { name: 'Filter' }));
}

/** The foot bar of the narrow layout. */
export const footBar = () => within(screen.getByRole('navigation', { name: 'Places' }));

/**
 * Go to a place: a pane link on the wide and the medium layout. On the narrow layout, a link
 * of the foot bar, or an item of its More menu.
 */
export async function goToPlace(user: UserEvent, name: string) {
  const foot = screen.queryByRole('navigation', { name: 'Places' });
  if (!foot) return user.click(paneItem(name));
  const link = within(foot).queryByRole('link', { name: new RegExp(`^${name}`) });
  if (link) return user.click(link);
  await user.click(within(foot).getByRole('button', { name: 'More' }));
  await user.click(await screen.findByRole('menuitem', { name }));
}

/** Whether a pane link's view is in front. */
export const isShowing = (name: string) => paneItem(name).getAttribute('aria-current') === 'true';

/** The one expanded node, as the card it grew into. */
export const expanded = () => screen.getByRole('dialog');

/** The panel's tab strip: the tabs of the worktree in view. */
export const tabStrip = () => screen.getByRole('tablist', { name: 'Open tabs' });

/** The panel's sidebar row for a worktree, named `<project> <nato>`. */
/** A **Worktree box** on the board, by worktree id. */
export const worktreeBox = (id: string) =>
  document.querySelector<HTMLElement>(`[data-testid="worktree-box"][data-worktree-id="${id}"]`);

export const worktreeRow = (name: string) =>
  within(screen.getByRole('tablist', { name: 'Worktrees' })).getByRole('tab', { name });

/**
 * The active tab's body. Not found by role alone: the worktree group around it
 * is the sidebar's tabpanel, so the page holds two.
 */
export const tabBody = () => screen.getByTestId('panel-body');

/** The keys of the tabs in the strip, in strip order. */
export const stripKeys = () =>
  within(tabStrip())
    .getAllByRole('tab')
    .map((t) => t.getAttribute('data-tab-key'));

/** The **Screen head** of a pushed narrow screen. */
export const screenHead = () => within(screen.getByTestId('screen-head'));

/** The **Node tabs** of a pushed narrow screen. */
export const nodeTab = (name: string | RegExp) =>
  within(screen.getByRole('tablist', { name: 'Node tabs' })).getByRole('tab', { name });

/** Open the side sheet of a pushed narrow screen from More, and read inside it. */
export async function openSheet(user: UserEvent) {
  await user.click(screenHead().getByRole('button', { name: 'More' }));
  return within(screen.getByRole('dialog', { name: 'More' }));
}

/** Open a node's session from its expanded card. */
export async function openSession(user: UserEvent, taskId: string) {
  clickNode(taskId);
  await user.click(within(expanded()).getByRole('link', { name: 'Open the session' }));
}

/** Pick a tab from the tab picker of the worktree in view: the panel's, or the narrow detail's. */
export async function pickTab(user: UserEvent, name: string | RegExp) {
  await user.click(screen.getByRole('button', { name: 'Open a tab' }));
  await user.click(await screen.findByRole('menuitem', { name }));
}

/** The count the attention tag reads: attention items and unanswered agents. 0 when it hides. */
export const chipCount = () =>
  Number(screen.queryByTestId('attention-count')?.textContent?.replace(/\D/g, '') ?? 0);

/** The `data-state` a task's node draws with, or undefined when it draws none. */
export const nodeState = (taskId: string) =>
  document.querySelector(`[data-task-id="${taskId}"]`)?.getAttribute('data-state');

/** The commands sent since request `from`: every call but a read, path decoded. */
export function commandsSince(server: FakeServer, from: number): string[] {
  return server.requests
    .slice(from)
    .filter((r) => r.method !== 'GET')
    .map((r) => `${r.method} ${decodeURIComponent(r.path)}`);
}

/** Stop an agent, as a terminate does: the row stays in the world, exited. */
export function exitAgent(server: FakeServer, agentId: string) {
  server.change({ kind: 'agent', ids: [agentId] }, (w) => {
    w.agents[agentId] = {
      ...w.agents[agentId]!,
      state: 'exited',
      exitCode: 0,
      pendingRequestIds: [],
    };
  });
}

/**
 * Put a task away, as a cancel and an Off desk do: it stays in the world,
 * cancelled and off the desk, so it holds no worktree. Resolves once its node
 * has left the board, so the app has read both changes.
 */
export async function putAway(server: FakeServer, taskId: string) {
  server.change({ kind: 'task', ids: [taskId] }, (w) => {
    w.tasks[taskId] = { ...w.tasks[taskId]!, status: 'cancelled' };
  });
  server.change({ kind: 'desk', ids: [`task:${taskId}`] }, (w) => {
    delete w.desk[`task:${taskId}`];
  });
  await waitFor(() => expect(document.querySelector(`[data-task-id="${taskId}"]`)).toBeNull());
}

/**
 * A pointer drag on `el`: a press at `from`, moves in 10px steps to `from + by`,
 * then a release unless `release` is false.
 *
 * jsdom stamps an event with `Date.now()`, so the clock is stepped
 * `msPerStep` per move. That makes the drag's speed a choice of the test: the
 * default 50ms a step is slow, so no flick closes anything by accident.
 */
export function touchDrag(
  el: Element,
  {
    from,
    by,
    msPerStep = 50,
    release = true,
    pointerType = 'touch',
  }: {
    from: { x: number; y: number };
    by: { x?: number; y?: number };
    msPerStep?: number;
    release?: boolean;
    pointerType?: 'touch' | 'mouse';
  },
) {
  const dx = by.x ?? 0;
  const dy = by.y ?? 0;
  const at = { pointerId: 1, pointerType, isPrimary: true };
  let now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
  try {
    fireEvent.pointerDown(el, { ...at, clientX: from.x, clientY: from.y });
    const steps = Math.max(Math.abs(dx), Math.abs(dy)) / 10;
    for (let i = 1; i <= steps; i++) {
      now += msPerStep;
      fireEvent.pointerMove(el, {
        ...at,
        clientX: from.x + (dx * i) / steps,
        clientY: from.y + (dy * i) / steps,
      });
    }
    if (release) fireEvent.pointerUp(el, { ...at, clientX: from.x + dx, clientY: from.y + dy });
  } finally {
    clock.mockRestore();
  }
}

/**
 * The chips of a task-list field of a form, such as Follows, by their labels. `null` when the
 * form does not draw the field, as a folded Advanced does not draw an empty one.
 */
export function listChips(form: HTMLElement, label: string): string[] | null {
  const field = within(form).queryByText(label, { selector: 'label' })?.parentElement;
  if (!field) return null;
  return within(field)
    .queryAllByRole('button', { name: /^Remove / })
    .map((b) => b.getAttribute('aria-label')!.replace(/^Remove /, ''));
}

type Scope = ReturnType<typeof within>;

/** The trigger of the Project filter's menu. Its name is the label, then the pick in words. */
export const projectField = (scope: Scope) => scope.getByRole('button', { name: /^Project / });

/** The Project pick in words, as the field shows it: `all`, or the projects joined by ", ". */
export const projectPick = (scope: Scope) => projectField(scope).textContent;

/** Toggle projects in the Project filter's menu, then close the menu. The Filter popout stays open. */
export async function toggleProjects(user: UserEvent, scope: Scope, ...projects: string[]) {
  await user.click(projectField(scope));
  for (const project of projects)
    await user.click(scope.getByRole('menuitemcheckbox', { name: project }));
  // The trigger closes its menu, where an Escape could also close the sheet around it.
  await user.click(projectField(scope));
}

/** The projects the Project filter's menu offers, in order. Opens the menu and closes it. */
export async function offeredProjects(user: UserEvent, scope: Scope) {
  await user.click(projectField(scope));
  const offered = scope
    .getAllByRole('menuitemcheckbox')
    // The last child is the label: the check box before it is hidden from the item's name.
    .map((item: HTMLElement) => item.lastChild?.textContent);
  await user.click(projectField(scope));
  return offered;
}
