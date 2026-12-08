import { QueryClient } from '@tanstack/react-query';
import { render, waitFor } from '@testing-library/react';
import { createMemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';
import { ApiProvider } from '../api/ApiProvider';
import { createFakeServer } from '../fake/fakeServer';
import { makeAgent, makeDocument, makeTask, worldWith } from '../fake/fixtures';
import { comm } from '../fake/seedWorld';
import { documentTab } from '../selectors/tabs';
import { useAppStore } from '../store/store';
import type { BodyShow, PanelTab } from '../store/uiSlice';
import { setViewportWidth } from '../test/setup';
import { parseLocation, type Loc } from './location';
import { NavRouter } from './NavRouter';
import { routesFor } from './routes';

const TASK_ID = 'northwind/NORT-7';

/** The body and the open tabs the app had before the tap: persisted from the last visit. */
function persisted(body: BodyShow, tabs: PanelTab[] = []) {
  useAppStore.setState((s) => ({ ui: { ...s.ui, body, tabs } }));
}

/**
 * Open `/link?uri=<uri>` at `width` and wait for the redirect. The location it lands on, and
 * its history.
 */
async function openLink(uri: string, width = 1920) {
  setViewportWidth(width);
  const world = worldWith({
    tasks: [makeTask({ id: TASK_ID, title: 'Add order export' })],
    agents: [makeAgent({ id: 'ag1', taskId: TASK_ID })],
    documents: [makeDocument({ id: 'doc-1', title: 'Plan', status: 'awaiting-review' })],
  });
  world.comms.c1 = comm({ id: 'c1', title: 'Release notes', codename: 'brisk-otter' });
  const server = createFakeServer({ world });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter(routesFor(<div />), {
    initialEntries: [`/link?uri=${encodeURIComponent(uri)}`],
  });
  render(
    <ApiProvider api={server.api} queryClient={queryClient}>
      <NavRouter router={router} />
    </ApiProvider>,
  );
  await waitFor(() => expect(router.state.location.pathname).not.toBe('/link'));
  const { pathname, search } = router.state.location;
  return { loc: parseLocation(pathname, search)!, router };
}

describe('/link', () => {
  beforeEach(() => useAppStore.getState().reset());

  it.each<[string, string, (loc: Loc) => unknown, unknown]>([
    ['a task', 'mael:task/northwind/NORT-7', (l) => l.card, { kind: 'task', id: TASK_ID }],
    ['a session', 'mael:session/ag1', (l) => l.panel?.key, 'session:ag1'],
    ['a document', 'mael:doc/doc-1', (l) => l.panel?.key, 'document:doc-1'],
    ['a comm', 'mael:comm/brisk-otter', (l) => l.commDetail, 'c1'],
  ])('opens %s, as its link card does', async (_case, uri, read, expected) => {
    const { loc } = await openLink(uri);
    expect(read(loc)).toEqual(expected);
  });

  it('opens the desk for a target that is missing', async () => {
    const { loc, router } = await openLink('mael:task/northwind/NORT-404');
    expect(router.state.location.pathname).toBe('/desk/graph');
    expect(loc.card).toBeNull();
    expect(loc.panel).toBeNull();
  });

  it('replaces its own entry, so Back does not open it again', async () => {
    const { router } = await openLink('mael:task/northwind/NORT-7');
    expect(router.state.historyAction).toBe('REPLACE');
  });

  it('brings the desk beside a full-width panel, for a card on the wide layout', async () => {
    persisted('rightOnly', [documentTab('doc-1')]);
    const { loc } = await openLink('mael:task/northwind/NORT-7');
    expect(loc.card).toEqual({ kind: 'task', id: TASK_ID });
    expect(useAppStore.getState().ui.body).toBe('split');
  });

  it('shows the view in place of the panel, for a card on the medium layout', async () => {
    persisted('split', [documentTab('doc-1')]);
    const { loc } = await openLink('mael:task/northwind/NORT-7', 1100);
    expect(loc.card).toEqual({ kind: 'task', id: TASK_ID });
    expect(useAppStore.getState().ui.body).toBe('leftOnly');
  });

  it('shows the panel, for a document on the medium layout', async () => {
    persisted('leftOnly');
    const { loc } = await openLink('mael:doc/doc-1', 1100);
    expect(loc.panel?.key).toBe('document:doc-1');
    await waitFor(() => expect(useAppStore.getState().ui.body).toBe('split'));
  });
});
