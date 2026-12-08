import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FakeServer } from './fake/fakeServer';
import { makeAttention } from './fake/fixtures';
import type { Attention } from './protocol/attention';
import { zoneForState } from './protocol/progress';
import { parseLocation } from './nav/location';
import type { AppRouter } from './nav/router';
import { TOAST_MS } from './shell/useAttentionToasts';
import { renderApp } from './test/renderApp';

/** Whether the page has focus, as `document.hasFocus` reads it. */
let focused = true;

/** An open item on NORT-7, whose agent runs. */
const item = (id: string, over: Partial<Attention> = {}) =>
  makeAttention({
    id,
    kind: 'question',
    agentId: 'a1f3c9e2',
    taskId: 'NORT-7',
    summary: `Ask ${id}`,
    raisedAt: new Date().toISOString(),
    ...over,
  });

/** Raise new items in one change. */
function raiseAll(server: FakeServer, items: Attention[]) {
  act(() => {
    server.change({ kind: 'attention', ids: items.map((i) => i.id) }, (w) => {
      for (const i of items) w.attention[i.id] = i;
    });
  });
}

/** Raise one new item. */
const raise = (server: FakeServer, id: string, over: Partial<Attention> = {}) =>
  raiseAll(server, [item(id, over)]);

/** Clear items in one change. */
function clear(server: FakeServer, ids: string[]) {
  act(() => {
    server.change({ kind: 'attention', ids }, (w) => {
      for (const id of ids)
        w.attention[id] = { ...w.attention[id]!, clearedAt: new Date().toISOString() };
    });
  });
}

const chipCount = () => Number(screen.getByTestId('attention-chip').getAttribute('data-count'));

const loc = (router: AppRouter) => {
  const { pathname, search } = router.state.location;
  return parseLocation(pathname, search)!;
};

const LIVE_TASK = 'northwind/NORT-90';

/**
 * Put a task on the desk that a link URI can name. A link URI names a task by its project and
 * local id, as a live world keys it. The seed's bare ids are not that form.
 */
function addLiveTask(server: FakeServer) {
  act(() => {
    server.change({ kind: 'task', ids: [LIVE_TASK] }, (w) => {
      w.tasks[LIVE_TASK] = {
        ...w.tasks['NORT-7']!,
        id: LIVE_TASK,
        notebookId: 'NORT-90',
        parent: '',
        follows: [],
        title: 'Export the orders',
      };
    });
    server.change({ kind: 'desk', ids: [`task:${LIVE_TASK}`] }, (w) => {
      w.desk[`task:${LIVE_TASK}`] = { id: `task:${LIVE_TASK}`, addedAt: new Date().toISOString() };
    });
  });
}

/** Raise an item on the live task, and wait until its toast names the task. */
async function raiseOnLiveTask(server: FakeServer) {
  addLiveTask(server);
  // An exited agent's item shows with no live agent.
  raise(server, 'att-card', { kind: 'agent_exited', taskId: LIVE_TASK, agentId: null });
  await waitFor(() => expect(toast()).toHaveTextContent('Export the orders'));
}

/** Let `ms` pass, after the effects of the last render have set their timers. */
async function pass(ms: number) {
  await act(async () => {});
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

const toast = () => screen.queryByTestId('attention-toast');

describe('Attention toast', () => {
  beforeEach(() => {
    focused = true;
    vi.spyOn(document, 'hasFocus').mockImplementation(() => focused);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('shows no toast for the items of the first world load', async () => {
    await renderApp();
    expect(screen.getByTestId('attention-chip')).not.toHaveAttribute('data-bounce');
    expect(toast()).toBeNull();
  });

  it('shows a new item with its task title and summary, and bounces the tag', async () => {
    const { server } = await renderApp();
    raise(server, 'att-new');
    const shown = await screen.findByTestId('attention-toast');
    expect(shown).toHaveTextContent('Plan the order export');
    expect(shown).toHaveTextContent('Ask att-new');
    expect(screen.getByTestId('attention-chip')).toHaveAttribute('data-bounce', 'att-new');
  });

  it('never shows an item that arrived while the page had no focus', async () => {
    const { server } = await renderApp();
    const before = chipCount();
    focused = false;
    raise(server, 'att-away', { taskId: null, agentId: 'f2c6a9d4' });
    await waitFor(() => expect(chipCount()).toBe(before + 1));
    focused = true;
    raise(server, 'att-back');
    const shown = await screen.findByTestId('attention-toast');
    expect(shown).not.toHaveTextContent('Ask att-away');
    expect(shown).toHaveTextContent('Ask att-back');
  });

  it('shows new items one at a time, oldest first, and drops a cleared one', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { server } = await renderApp();
    const ago = (s: number) => new Date(Date.now() - s * 1000).toISOString();
    // One change, newest first: the queue orders by when each was raised.
    raiseAll(server, [
      item('att-new', { raisedAt: ago(0) }),
      // On another node, so its clear shows in the tag's count.
      item('att-mid', { raisedAt: ago(30), taskId: null, agentId: 'f2c6a9d4' }),
      item('att-old', { raisedAt: ago(60) }),
    ]);
    expect(await screen.findByTestId('attention-toast')).toHaveTextContent('Ask att-old');
    // The toast on screen stays to its end; a queued one leaves at once.
    const raised = chipCount();
    clear(server, ['att-old', 'att-mid']);
    await waitFor(() => expect(chipCount()).toBe(raised - 1));
    expect(toast()).toHaveTextContent('Ask att-old');
    await pass(TOAST_MS);
    await waitFor(() => expect(toast()).toHaveTextContent('Ask att-new'));
    await pass(TOAST_MS);
    await waitFor(() => expect(toast()).toBeNull());
  });

  it("opens the item's card on a click, and closes", async () => {
    const { server, router } = await renderApp();
    await raiseOnLiveTask(server);
    await userEvent.click(toast()!);
    await waitFor(() => expect(loc(router).card).toEqual({ kind: 'task', id: LIVE_TASK }));
    await waitFor(() => expect(toast()).toBeNull());
  });

  it('opens the card screen on the narrow layout, and Back lands on the list', async () => {
    const { server, router } = await renderApp({ viewport: 'narrow' });
    await raiseOnLiveTask(server);
    await userEvent.click(toast()!);
    await waitFor(() => expect(loc(router).card).toEqual({ kind: 'task', id: LIVE_TASK }));
    expect(loc(router).panel).toBeNull();
    act(() => {
      void router.navigate(-1);
    });
    await waitFor(() => expect(loc(router).card).toBeNull());
    expect(loc(router).zone).toBe(zoneForState('needs-attention'));
  });

  it("opens a document review's document tab", async () => {
    const { server, router } = await renderApp();
    raise(server, 'att-doc', { kind: 'document_review', documentId: 'doc-nort12-notes' });
    await userEvent.click(await screen.findByTestId('attention-toast'));
    await waitFor(() => expect(loc(router).panel?.key).toBe('document:doc-nort12-notes'));
  });
});
