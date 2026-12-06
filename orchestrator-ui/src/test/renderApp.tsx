import { fireEvent, render, screen, waitFor, type RenderResult } from '@testing-library/react';
import { StrictMode } from 'react';
import { QueryClient } from '@tanstack/react-query';
import { createMemoryRouter } from 'react-router';
import { App } from '../App';
import type { AppRouter } from '../nav/router';
import { routes } from '../nav/routes';
import { keys } from '../api/keys';
import { resetToPageLoad } from '../store/store';
import { useDeskViewStore } from '../canvas/deskViewStore';
import { fakeDeps } from '../fake/fakeDeps';
import type { FakeServer, FakeServerOptions, Refusal } from '../fake/fakeServer';
import type { FakeVoiceDevices } from '../fake/fakeVoice';
import { SCENARIOS, type ScenarioName } from '../fake/scenarios';
import { setViewportWidth } from './setup';

/** How long each fake operation step takes in the suite. */
export const OPERATION_STEP_MS = 20;

/** The three viewports the app draws for: a phone, a laptop and the main monitor. */
export const VIEWPORTS = { narrow: 390, medium: 1440, wide: 1920 } as const;

/** The seven list queries the world is read from. */
const LIST_KEYS = [
  keys.projects(),
  keys.worktrees(),
  keys.tasks.list(),
  keys.agents.list(),
  keys.attention(),
  keys.desk(),
  keys.documents.list(),
];

/**
 * Mount the app on a fake server holding the seed world, behind the API, the
 * change stream and the transcript sockets. Move the world with
 * `server.change`, `server.append` and `server.patch`.
 *
 * With `ready: false` the server holds every reply, so every list query is
 * still loading. The test releases when it is ready to see the world arrive.
 * A scenario whose browser is not signed in returns at once, too.
 *
 * With `strict: true` the tree is wrapped in `<StrictMode>`, the way `main.tsx`
 * mounts it, so the test sees the remount.
 *
 * With `viewport: 'narrow'` the app draws the narrow layout: the deck list in
 * place of the canvas, and no panel. `'medium'` draws the medium layout. It
 * defaults to `wide`.
 *
 * `url` is the URL the app opens on; the returned `router` holds its history.
 * `reload` mounts the app afresh on the same server, as a page reload does: a
 * new query cache, a new router at the same URL, and nothing held in memory.
 */
export async function renderApp(
  opts: {
    ready?: boolean;
    strict?: boolean;
    viewport?: keyof typeof VIEWPORTS;
    /** The world to open on. The seed, `desk`, when left out. */
    scenario?: ScenarioName;
    /** In place of the seeded transcripts. `{}` gives every agent an empty one. */
    transcripts?: FakeServerOptions['transcripts'];
    /** The URL to open on: a path and a search. The desk when left out. */
    url?: string;
    /** Routes the server refuses from the first request, as `server.refuse` sets them. */
    refuse?: { route: RegExp; error: Refusal }[];
  } = {},
): Promise<
  RenderResult & {
    server: FakeServer;
    queryClient: QueryClient;
    router: AppRouter;
    reload: () => Promise<void>;
    /** The microphone and speaker of **Voice mode**. */
    voice: FakeVoiceDevices;
  }
> {
  // Before the render: the layout is read on the first pass, not in an effect.
  setViewportWidth(VIEWPORTS[opts.viewport ?? 'wide']);
  // The store is a module singleton: a test must not inherit the view, the
  // filters or the tabs the one before it left. The tabs a refresh keeps are
  // read back, as a page load reads them: `setup.ts` clears them between tests,
  // so only a second mount in one test finds any.
  resetToPageLoad();
  // The view of the desk graph is a store of its own: a zoom must not leak either.
  useDeskViewStore.getState().reset();
  const seed = SCENARIOS[opts.scenario ?? 'desk'].build();
  const { server, queryClient, deps, voice } = fakeDeps(
    { ...seed, transcripts: opts.transcripts ?? seed.transcripts },
    // Short, so an operation ends inside a `waitFor`; long enough that a
    // test can still see one running.
    { stepMs: OPERATION_STEP_MS },
  );
  if (opts.ready === false) server.hold();
  for (const { route, error } of opts.refuse ?? []) server.refuse(route, error);
  // A memory router, so a test reads `router.state.location` and moves with `router.navigate`.
  const router = createMemoryRouter(routes, { initialEntries: [opts.url ?? '/desk/graph'] });
  deps.router = router;
  const tree = opts.strict ? (
    <StrictMode>
      <App deps={deps} />
    </StrictMode>
  ) : (
    <App deps={deps} />
  );
  const utils = render(tree);
  const loaded = (client: QueryClient) =>
    waitFor(() => {
      for (const key of LIST_KEYS) {
        if (client.getQueryState(key)?.status !== 'success') throw new Error('not loaded');
      }
    });
  const reload = async () => {
    const { location } = router.state;
    utils.unmount();
    resetToPageLoad();
    const client = new QueryClient({ defaultOptions: queryClient.getDefaultOptions() });
    const again = createMemoryRouter(routes, {
      initialEntries: [`${location.pathname}${location.search}`],
    });
    const app = <App deps={{ ...deps, queryClient: client, router: again }} />;
    render(opts.strict ? <StrictMode>{app}</StrictMode> : app);
    await loaded(client);
  };
  // A browser with no sign-in draws the Sign-in screen and reads no world.
  if (seed.world.auth.state !== 'signed_in') {
    return { server, queryClient, router, reload, voice, ...utils };
  }
  // The app mounts once the sign-in is read; a held server still answers it.
  await waitFor(() => {
    if (queryClient.getQueryState(keys.auth())?.status === 'pending') throw new Error('gated');
  });
  if (opts.ready === false) return { server, queryClient, router, reload, voice, ...utils };
  await loaded(queryClient);
  return { server, queryClient, router, reload, voice, ...utils };
}

/** Resize the window of a mounted app, as a drag of its edge or a turn of a phone does. */
export function resizeTo(viewport: keyof typeof VIEWPORTS | number) {
  setViewportWidth(typeof viewport === 'number' ? viewport : VIEWPORTS[viewport]);
}

/**
 * Click a canvas node: a plain click event, as the canvas reads it from `data-task-id`. A
 * document or the Changes tab takes the full width, so a user first presses "Show the desk".
 */
export function clickNode(taskId: string): Element {
  if (!document.querySelector('[data-testid="canvas"]')) {
    const showDesk = screen.queryByRole('button', { name: 'Show the desk' });
    if (showDesk) fireEvent.click(showDesk);
  }
  const node = document.querySelector(`[data-task-id="${taskId}"]`);
  if (!node) throw new Error(`No node for ${taskId}`);
  fireEvent.click(node);
  return node;
}

/** Press one key on whatever has focus, else the body. */
export function pressKey(key: string) {
  fireEvent.keyDown(document.activeElement ?? document.body, { key });
}

/**
 * Select `text[start, end)` inside a text node, as a drag would. jsdom queues
 * selectionchange; the helper fires it at once so the test needs no wait.
 */
export function selectText(node: Node, start: number, end: number) {
  const range = document.createRange();
  range.setStart(node, start);
  range.setEnd(node, end);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  fireEvent(document, new Event('selectionchange'));
}
