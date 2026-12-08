import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type * as AgentMessageModule from './cards/AgentMessage';

import { clickNode, renderApp } from '../test/renderApp';
import { exitAgent, putAway } from '../test/appHelpers';

/** How many times an agent message drew. The real card still draws. */
const agentMessageDraws = vi.hoisted(() => ({ count: 0 }));
vi.mock('./cards/AgentMessage', async (importOriginal) => {
  const actual = await importOriginal<typeof AgentMessageModule>();
  return {
    AgentMessage: (props: Parameters<typeof actual.AgentMessage>[0]) => {
      agentMessageDraws.count += 1;
      return createElement(actual.AgentMessage, props);
    },
  };
});

const head = () => screen.getByTestId('session-head');

/** Compact, an item of the head's "more" menu, which this opens when it is shut. */
function compactItem() {
  const more = within(head()).getByRole('button', { name: 'More session actions' });
  if (more.getAttribute('aria-expanded') !== 'true') fireEvent.click(more);
  return within(head()).getByRole('menuitem', { name: 'Compact' });
}

/** Open the session of the seed's free agent, which runs in `maelstrom-bravo`. */
async function openFreeAgentSession(user: ReturnType<typeof userEvent.setup>) {
  clickNode('f2c6a9d4');
  await user.click(
    within(screen.getByRole('dialog')).getByRole('link', { name: 'Open the session' }),
  );
  return screen.getByTestId('session-tab');
}

/** Open a task agent's session: NORT-9, which runs in `northwind-bravo`. */
async function openTaskSession(user: ReturnType<typeof userEvent.setup>) {
  clickNode('NORT-9');
  await user.click(
    within(screen.getByRole('dialog')).getByRole('link', { name: 'Open the session' }),
  );
  return screen.getByTestId('session-tab');
}

describe('the session header', () => {
  it('names where a free agent runs, which nothing else on its session says', async () => {
    const user = userEvent.setup();
    await renderApp();
    await openFreeAgentSession(user);

    // The worktree carries the project, so the two are one field.
    expect(head()).toHaveTextContent('maelstrom-bravo');
    expect(head()).toHaveTextContent('feat/task-index');
    // The agent reports the resolved id; the header says the alias.
    expect(head()).toHaveTextContent('opus');
    expect(head()).not.toHaveTextContent('claude-opus-5');
  });

  it('names the task over one facts row, then Stop, with the rest in a "more" menu', async () => {
    const user = userEvent.setup();
    await renderApp();
    await openTaskSession(user);

    // The task title, then the facts: the task id, the state words, then the
    // model, the context and the cost.
    expect(head()).toHaveTextContent('Migrate to Postgres 16');
    const rows = head().querySelectorAll('[data-testid="session-head-row"]');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent('NORT-9');
    expect(rows[0]).toHaveTextContent('152k ctx');
    expect(within(head()).getByRole('button', { name: 'Stop' })).toBeInTheDocument();
    expect(within(head()).queryByRole('button', { name: 'Compact' })).toBeNull();
    await user.click(within(head()).getByRole('button', { name: 'More session actions' }));
    expect(compactItem()).toBeInTheDocument();
  });

  it('names a free agent by its own label, with its id in the facts row', async () => {
    const user = userEvent.setup();
    await renderApp();
    await openFreeAgentSession(user);
    const rows = head().querySelectorAll('[data-testid="session-head-row"]');
    expect(rows[0]).toHaveTextContent('f2c6a9d4');
    expect(rows[0]).toHaveTextContent('maelstrom-bravo');
  });

  it('says how full the context is and what the session has spent', async () => {
    const user = userEvent.setup();
    await renderApp();
    await openFreeAgentSession(user);

    // 12,300 tokens of context and $0.19 in the seed.
    expect(head()).toHaveTextContent('12k ctx');
    expect(head()).toHaveTextContent('$0.19');
  });

  it('reports the context rather than the work the session has done', async () => {
    const user = userEvent.setup();
    await renderApp();
    await openTaskSession(user);

    // NORT-9's agent has run up 1,240,000 tokens but holds 152,000 of context.
    // The larger number is the one a reader must not mistake for the window.
    expect(head()).toHaveTextContent('152k ctx');
    expect(head()).not.toHaveTextContent('1.2M');
  });

  it('follows the context down when the agent compacts', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    await openTaskSession(user);
    expect(head()).toHaveTextContent('152k ctx');

    // A compact is the whole point of showing the number: it must fall.
    server.change({ kind: 'agent', ids: ['d9a4c7f1'] }, (w) => {
      w.agents['d9a4c7f1'] = { ...w.agents['d9a4c7f1']!, contextTokens: 18_000 };
    });
    await waitFor(() => expect(head()).toHaveTextContent('18k ctx'));
  });

  it('says nothing about a context or a cost an agent has not run up yet', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    server.change({ kind: 'agent', ids: ['f2c6a9d4'] }, (w) => {
      w.agents['f2c6a9d4'] = { ...w.agents['f2c6a9d4']!, contextTokens: 0, costUsd: 0 };
    });
    await openFreeAgentSession(user);

    await waitFor(() => expect(head()).not.toHaveTextContent('ctx'));
    expect(head()).not.toHaveTextContent('$');
    // The worktree is still there: only the empty fields drop out.
    expect(head()).toHaveTextContent('maelstrom-bravo');
  });

  it('still names the worktree the world has not read yet', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    // A worktree the poll has not reached: the agent knows its id regardless.
    server.change({ kind: 'worktree', ids: [] }, (w) => {
      delete w.worktrees['maelstrom-bravo'];
    });
    await openFreeAgentSession(user);

    await waitFor(() => expect(head()).toHaveTextContent('maelstrom-bravo'));
    expect(head()).toHaveTextContent('opus');
  });

  it('gives a subagent no metadata, because it has no session of its own', async () => {
    const user = userEvent.setup();
    await renderApp();
    await openTaskSession(user);
    // The strip under the transcript is the only way into a subagent's tab.
    await user.click(screen.getByRole('link', { name: /Find every collation-sensitive query/ }));

    expect(head()).toHaveTextContent('d9a4c7f1.1');
    expect(head()).not.toHaveTextContent('ctx');
    expect(head()).not.toHaveTextContent('northwind-bravo');
  });
});

/** The boundary NORT-9's agent emits when a compact finishes. */
function compactBoundary(server: Awaited<ReturnType<typeof renderApp>>['server']) {
  server.append('d9a4c7f1', {
    id: 'd9a4c7f1-compact',
    ts: '',
    type: 'compact',
    trigger: 'manual',
    preTokens: 23238,
    postTokens: 3046,
  });
}

describe('the compact button', () => {
  it('asks the agent to compact, which is its own command and not a UI fold', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    // Idle first: the seed's agent is mid-turn, and a working agent is not
    // asked to compact — see the test below.
    server.change({ kind: 'agent', ids: ['d9a4c7f1'] }, (w) => {
      w.agents['d9a4c7f1'] = { ...w.agents['d9a4c7f1']!, state: 'idle' };
    });
    await openTaskSession(user);
    await waitFor(() => expect(compactItem()).not.toHaveAttribute('aria-disabled'));

    await user.click(compactItem());

    await waitFor(() => {
      const said = server.requests.find((r) => r.path.endsWith('/say'));
      expect(said).toBeDefined();
      expect((said!.body as { text: string }).text).toBe('/compact');
    });
  });

  it('compacts an agent whose turn ended while its background shell runs', async () => {
    // No turn is open, so the agent is free to take one.
    const user = userEvent.setup();
    const { server } = await renderApp();
    server.change({ kind: 'agent', ids: ['d9a4c7f1'] }, (w) => {
      w.agents['d9a4c7f1'] = {
        ...w.agents['d9a4c7f1']!,
        state: 'background',
        backgroundShells: [{ id: 'b1', description: 'Serve the app' }],
      };
    });
    await openTaskSession(user);
    await waitFor(() => expect(compactItem()).not.toHaveAttribute('aria-disabled'));
  });

  it('stays busy until the boundary arrives, because the relay returns long before', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    server.change({ kind: 'agent', ids: ['d9a4c7f1'] }, (w) => {
      w.agents['d9a4c7f1'] = { ...w.agents['d9a4c7f1']!, state: 'idle' };
    });
    await openTaskSession(user);
    await waitFor(() => expect(compactItem()).not.toHaveAttribute('aria-disabled'));

    await user.click(compactItem());

    // `say` resolves when the server accepts the relay, which is a pure
    // relay — the compaction itself takes 10s–130s after that.
    await waitFor(() => expect(compactItem()).toHaveAttribute('aria-busy', 'true'));

    compactBoundary(server);

    await waitFor(() => expect(compactItem()).not.toHaveAttribute('aria-disabled'));
  });

  it('gives up when the agent goes idle without compacting, which is the refusal', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    server.change({ kind: 'agent', ids: ['d9a4c7f1'] }, (w) => {
      w.agents['d9a4c7f1'] = { ...w.agents['d9a4c7f1']!, state: 'idle' };
    });
    await openTaskSession(user);
    await waitFor(() => expect(compactItem()).not.toHaveAttribute('aria-disabled'));

    await user.click(compactItem());
    await waitFor(() => expect(compactItem()).toHaveAttribute('aria-busy', 'true'));

    // "Not enough messages to compact." is ordinary assistant text followed by
    // an ordinary successful result, so the turn ending is the only signal
    // there is — and it must not be mistaken for a finished compact.
    server.append('d9a4c7f1', {
      id: 'd9a4c7f1-refused',
      ts: '',
      type: 'turn_result',
      subtype: 'success',
      costUsd: 0.01,
      durationMs: 900,
    });

    // The title carries the error, so this pins the refusal rather than the
    // mere presence of an alert — the backstop would also raise one.
    await waitFor(() =>
      expect(compactItem()).toHaveAttribute('title', expect.stringContaining('did not compact')),
    );
  });

  it('gives up when the agent exits, which appends no transcript item at all', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    server.change({ kind: 'agent', ids: ['d9a4c7f1'] }, (w) => {
      w.agents['d9a4c7f1'] = { ...w.agents['d9a4c7f1']!, state: 'idle' };
    });
    await openTaskSession(user);
    await waitFor(() => expect(compactItem()).not.toHaveAttribute('aria-disabled'));

    await user.click(compactItem());
    await waitFor(() => expect(compactItem()).toHaveAttribute('aria-busy', 'true'));

    // `mark_exited` emits no transcript item, so without reading the agent's
    // own state the button would spin out the whole five-minute backstop.
    server.change({ kind: 'agent', ids: ['d9a4c7f1'] }, (w) => {
      w.agents['d9a4c7f1'] = { ...w.agents['d9a4c7f1']!, state: 'exited', exitCode: 1 };
    });

    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());
  });

  it('draws the boundary in the transcript, where the operator can see it fell', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    await openTaskSession(user);

    compactBoundary(server);

    const rule = await screen.findByTestId('compact');
    expect(rule).toHaveTextContent('compacted');
    // The header's own rounding, so the rule and the header read together.
    // The unit lands once, on the figure it ends on.
    expect(rule).toHaveTextContent('23k → 3k ctx');
  });

  it('folds the summary the compact carried over, which the harness wrote', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    await openTaskSession(user);

    server.append('d9a4c7f1', {
      id: 'd9a4c7f1-carried',
      ts: '',
      type: 'compact_summary',
      markdown: 'This session is being continued from a previous conversation.\n\nSummary: …',
    });

    const folded = await screen.findByTestId('compact-summary');
    // Folded, so the body does not bury the rule directly above it.
    expect(folded.tagName).toBe('DETAILS');
    expect(folded).not.toHaveAttribute('open');
    expect(folded).toHaveTextContent('carried over');
  });

  it('is not offered while the agent owes a turn, which would queue it behind the work', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    await openTaskSession(user);
    // NORT-9's agent is processing in the seed.
    expect(compactItem()).toHaveAttribute('aria-disabled', 'true');

    server.change({ kind: 'agent', ids: ['d9a4c7f1'] }, (w) => {
      w.agents['d9a4c7f1'] = { ...w.agents['d9a4c7f1']!, state: 'idle' };
    });
    await waitFor(() => expect(compactItem()).not.toHaveAttribute('aria-disabled'));
  });

  it('is not offered to an exited agent, which can take nothing', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    server.change({ kind: 'agent', ids: ['d9a4c7f1'] }, (w) => {
      w.agents['d9a4c7f1'] = { ...w.agents['d9a4c7f1']!, state: 'exited', exitCode: 0 };
    });
    await openTaskSession(user);

    await waitFor(() => expect(compactItem()).toHaveAttribute('aria-disabled', 'true'));
  });

  it('is not offered while the agent waits on a person, whose ask comes first', async () => {
    const user = userEvent.setup();
    await renderApp();
    // MAEL-52's agent is blocked on a question in the seed.
    clickNode('MAEL-52');
    await user.click(within(screen.getByRole('dialog')).getByRole('link', { name: 'Answer' }));

    expect(compactItem()).toHaveAttribute('aria-disabled', 'true');
  });

  it('is not offered to a subagent, which has no pipe of its own', async () => {
    const user = userEvent.setup();
    await renderApp();
    await openTaskSession(user);
    await user.click(screen.getByRole('link', { name: /Find every collation-sensitive query/ }));

    expect(screen.queryByRole('menuitem', { name: 'Compact' })).not.toBeInTheDocument();
  });

  it('drops its own pending bubble when the relay is refused', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    server.change({ kind: 'agent', ids: ['d9a4c7f1'] }, (w) => {
      w.agents['d9a4c7f1'] = { ...w.agents['d9a4c7f1']!, state: 'idle' };
    });
    await openTaskSession(user);
    await waitFor(() => expect(compactItem()).not.toHaveAttribute('aria-disabled'));
    const transcript = screen.getByTestId('transcript-scroll');
    server.refuse(/\/say/, { status: 500, code: 'internal_error' });

    // Held, for the same reason a fast-refused `say` needs it elsewhere in
    // this file: without it, the append and its removal can both land before
    // an assertion ever polls for the bubble.
    server.hold();
    await user.click(compactItem());

    expect(await within(transcript).findByText('/compact')).toBeInTheDocument();

    server.release();

    await waitFor(() => expect(within(transcript).queryByText('/compact')).not.toBeInTheDocument());
    // The button recovers rather than staying stuck on its own pending state.
    await waitFor(() => expect(compactItem()).not.toHaveAttribute('aria-disabled'));
  });
});

/**
 * Settle the session tab on seeded content before moving the world.
 *
 * Scoped to the tab: the expanded node card behind the panel draws the same
 * last message, so an unscoped query matches twice.
 */
async function settleOnSeed() {
  const tab = screen.getByTestId('session-tab');
  await within(tab).findByText('Rewriting the migration for the new collation.');
  return tab;
}

/** The seeded transcript NORT-9's agent opens with. */
const SEEDED_ITEMS = 4;

/** The markdown of every drawn card, top to bottom. */
function drawnRows() {
  return screen.getAllByTestId('transcript-card').map((c) => c.textContent ?? '');
}

/**
 * Watch the jump the transcript makes to follow the tail.
 *
 * jsdom implements no `scrollIntoView` — which is why the call site guards it
 * with `?.` — and `vi.spyOn` cannot wrap a method that is not there, so the
 * property is defined before the spy replaces it.
 */
function watchScroll() {
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    writable: true,
    value: () => {},
  });
  return vi.spyOn(HTMLElement.prototype, 'scrollIntoView');
}

/**
 * Scroll the transcript container to its tail, or away from it.
 *
 * The geometry is defined on the container node, not on `HTMLElement`'s
 * prototype: `useClamped` measures every element it is given, so a prototype
 * spy silently forces the node card behind the panel into its clamped state
 * and the test asserts against a DOM whose layout is globally false.
 */
function scrollTranscriptTo(where: 'bottom' | 'up') {
  const el = screen.getByTestId('transcript-scroll');
  const geometry = { scrollHeight: 1000, clientHeight: 200 };
  for (const [prop, value] of Object.entries(geometry)) {
    Object.defineProperty(el, prop, { configurable: true, value });
  }
  Object.defineProperty(el, 'scrollTop', {
    configurable: true,
    value: where === 'bottom' ? 800 : 100,
  });
  fireEvent.scroll(el);
}

/** Append `count` assistant messages to NORT-9's agent, oldest first. */
function appendMany(
  server: Awaited<ReturnType<typeof renderApp>>['server'],
  count: number,
  label = 'event',
) {
  for (let i = 0; i < count; i += 1) {
    server.append('d9a4c7f1', {
      id: `d9a4c7f1-${label}-${i}`,
      ts: '',
      type: 'message',
      role: 'assistant',
      markdown: `${label} ${i}`,
    });
  }
}

describe('the transcript window', () => {
  it('draws the recent events and offers the rest, so a long session opens promptly', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    await openTaskSession(user);
    await settleOnSeed();

    const appended = 60;
    appendMany(server, appended);

    // The window opens on the tail, so the newest 50 draw and everything
    // older is held back — including the last of the seeded rows.
    await waitFor(() => expect(drawnRows()).toHaveLength(50));
    const held = SEEDED_ITEMS + appended - 50;
    expect(screen.getByRole('button', { name: `Show ${held} earlier events` })).toBeVisible();
    expect(drawnRows().at(0)).toContain(`event ${appended - 50}`);
    expect(drawnRows().at(-1)).toContain(`event ${appended - 1}`);
  });

  it('draws only the new row when the agent speaks', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    await openTaskSession(user);
    await settleOnSeed();
    appendMany(server, 5);
    await waitFor(() => expect(drawnRows()).toHaveLength(SEEDED_ITEMS + 5));

    agentMessageDraws.count = 0;
    appendMany(server, 1, 'next');
    await waitFor(() => expect(drawnRows()).toHaveLength(SEEDED_ITEMS + 6));
    expect(agentMessageDraws.count).toBe(1);
  });

  it('offers nothing while the whole session fits in one window', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    await openTaskSession(user);
    await settleOnSeed();

    // The clamp: fewer items than the window means no floor to hold and
    // nothing to reveal, which is what every short session hits.
    appendMany(server, 10);
    await waitFor(() => expect(drawnRows()).toHaveLength(SEEDED_ITEMS + 10));
    expect(screen.queryByRole('button', { name: /earlier events/ })).toBeNull();
  });

  it('keeps a revealed event on screen when the agent speaks again', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    await openTaskSession(user);
    await settleOnSeed();

    appendMany(server, 60);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /earlier events/ })).toBeVisible(),
    );

    await user.click(screen.getByRole('button', { name: /earlier events/ }));
    expect(await screen.findByText('event 0')).toBeInTheDocument();

    // The window anchors on the oldest revealed event, not on a count: one
    // more event extends the bottom rather than dropping that row off the top.
    appendMany(server, 1, 'later');
    expect(await screen.findByText('later 0')).toBeInTheDocument();
    expect(screen.getByText('event 0')).toBeInTheDocument();
  });

  it('holds the revealed events when a reconnect re-snapshots the transcript', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    await openTaskSession(user);
    await settleOnSeed();

    // 124 items, so one reveal lands mid-transcript rather than at its head:
    // the anchor is then an event a front-drop can shift without removing.
    appendMany(server, 120);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /earlier events/ })).toBeVisible(),
    );
    await user.click(screen.getByRole('button', { name: /earlier events/ }));
    expect(await screen.findByText('event 20')).toBeInTheDocument();
    expect(drawnRows().at(0)).toContain('event 20');

    // A lagging reconnect replaces `items` wholesale, and the host drops from
    // the front of its own list past its cap. That moves every surviving index
    // by three: an index-based floor would reopen three events further down,
    // where the id the reader opened on still names theirs.
    server.resnapshot('d9a4c7f1', 121, { dropFront: 3 });

    await waitFor(() => expect(screen.queryByText('Migrate to Postgres 16.')).toBeNull());
    expect(drawnRows().at(0)).toContain('event 20');
  });

  it('falls back to the tail when the revealed event is dropped from the front', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    await openTaskSession(user);
    await settleOnSeed();

    appendMany(server, 60);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /earlier events/ })).toBeVisible(),
    );
    await user.click(screen.getByRole('button', { name: /earlier events/ }));
    expect(await screen.findByText('event 0')).toBeInTheDocument();

    // The anchor itself is gone from the new snapshot. The window has nothing
    // to hold onto, so it reopens on the tail rather than on a wrong event.
    server.resnapshot('d9a4c7f1', 20, { dropFront: 30 });

    await waitFor(() => expect(screen.queryByText('event 0')).toBeNull());
    expect(drawnRows().length).toBeLessThanOrEqual(50);
  });
});

describe('opening another agent in the same tab', () => {
  it('follows the new agent’s tail, whatever the last agent’s reader was doing', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    await openTaskSession(user);
    await settleOnSeed();

    // The scroll position is what carries across an agent change, because the
    // tab reads it from a ref rather than from the transcript. Leave the first
    // agent scrolled up, which is the state that must not be inherited.
    const scrolled = watchScroll();
    scrollTranscriptTo('up');
    appendMany(server, 1, 'parent');
    await screen.findByText('parent 0');
    expect(scrolled).not.toHaveBeenCalled();

    // The subagent strip is the way into another agent's session.
    await user.click(screen.getByRole('link', { name: /Find every collation-sensitive query/ }));
    expect(await screen.findByText('Grep for ORDER BY name.')).toBeInTheDocument();

    // A reader who has never scrolled this agent is at its tail, so it follows.
    server.append('d9a4c7f1.1', {
      id: 'd9a4c7f1.1-said',
      ts: '',
      type: 'message',
      role: 'assistant',
      markdown: 'child 0',
    });
    await screen.findByText('child 0');
    expect(scrolled).toHaveBeenCalled();
  });
});

describe('following the transcript', () => {
  it('does not drag the reader down when they are reading history', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    await openTaskSession(user);
    await settleOnSeed();

    const scrolled = watchScroll();
    // Away from the tail first, then back to it: one scenario, so the two
    // assertions differ only in where the reader sits. Without the second
    // half, a guard that never followed at all would pass the first.
    scrollTranscriptTo('up');
    appendMany(server, 1, 'interrupting');
    await screen.findByText('interrupting 0');
    expect(scrolled).not.toHaveBeenCalled();

    scrollTranscriptTo('bottom');
    appendMany(server, 1, 'resumed');
    await screen.findByText('resumed 0');
    expect(scrolled).toHaveBeenCalled();
  });

  it('follows the tail again once the reader returns to the bottom', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    await openTaskSession(user);
    await settleOnSeed();

    const scrolled = watchScroll();
    scrollTranscriptTo('bottom');

    appendMany(server, 1, 'following');
    await screen.findByText('following 0');
    expect(scrolled).toHaveBeenCalled();
  });
});

describe('a partial message', () => {
  const partial = (markdown: string) => ({
    id: 'd9a4c7f1-partial',
    ts: '',
    type: 'message' as const,
    role: 'assistant' as const,
    markdown,
    partial: true,
  });

  it('grows in one card, and the reader at the tail follows it', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    const tab = await openTaskSession(user);
    await settleOnSeed();

    server.append('d9a4c7f1', partial('The index'));
    const card = (await within(tab).findByText('The index')).closest<HTMLElement>(
      '[data-testid="transcript-card"]',
    )!;
    expect(card.querySelector('[data-partial]')).not.toBeNull();

    // The count of items does not change while a message grows, so the
    // follow cannot key on it alone. Away from the tail first, as above.
    const scrolled = watchScroll();
    scrollTranscriptTo('up');
    server.partial('d9a4c7f1', 'd9a4c7f1-partial', 'The index is half built');
    await within(card).findByText('The index is half built');
    expect(scrolled).not.toHaveBeenCalled();

    scrollTranscriptTo('bottom');
    server.partial('d9a4c7f1', 'd9a4c7f1-partial', 'The index is built');
    await within(card).findByText('The index is built');
    expect(scrolled).toHaveBeenCalled();

    scrolled.mockClear();
    server.patch('d9a4c7f1', 'd9a4c7f1-partial', {
      markdown: 'The index is built and the query uses it',
      partial: false,
    });
    await within(card).findByText('The index is built and the query uses it');
    expect(scrolled).toHaveBeenCalled();
    expect(card.isConnected).toBe(true);
    expect(card.querySelector('[data-partial]')).toBeNull();
    expect(drawnRows()).toHaveLength(SEEDED_ITEMS + 1);
  });
});

describe('a partial message under a later item', () => {
  it('is still followed, because a message sent while the agent writes lands after it', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    const tab = await openTaskSession(user);
    await settleOnSeed();
    const said = { ts: '', type: 'message' as const };
    server.append('d9a4c7f1', {
      ...said,
      id: 'd9a4c7f1-partial',
      role: 'assistant',
      markdown: 'The index',
      partial: true,
    });
    server.append('d9a4c7f1', {
      ...said,
      id: 'd9a4c7f1-typed',
      role: 'user',
      markdown: 'And the query?',
    });
    await within(tab).findByText('And the query?');

    const scrolled = watchScroll();
    scrollTranscriptTo('bottom');
    server.partial('d9a4c7f1', 'd9a4c7f1-partial', 'The index is half built');
    await within(tab).findByText('The index is half built');
    expect(scrolled).toHaveBeenCalled();
  });
});

describe('sending a message', () => {
  it('shows the message at once, before the `say` POST even resolves', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    await openTaskSession(user);
    await settleOnSeed();
    const transcript = screen.getByTestId('transcript-scroll');

    // Held: the fake echoes synchronously on resolving, unlike the real
    // daemon, so without holding it this couldn't isolate the client-side
    // append from the fake's own confirmation.
    server.hold();
    await user.type(screen.getByLabelText('Message to agent'), 'Rebase onto main');
    await user.click(screen.getByRole('button', { name: 'Send' }));

    expect(await within(transcript).findByText('Rebase onto main')).toBeInTheDocument();

    // The `say` POST resolves and the fake appends the echo, the way the
    // daemon eventually does.
    server.release();

    // Exactly one copy: the local stand-in is gone, not stacked with the echo.
    await waitFor(() =>
      expect(within(transcript).getAllByText('Rebase onto main')).toHaveLength(1),
    );
  });

  it('drops the pending bubble and keeps the text when the send fails', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    await openTaskSession(user);
    await settleOnSeed();
    const transcript = screen.getByTestId('transcript-scroll');
    server.refuse(/\/say/, { status: 500, code: 'internal_error' });

    // Held: on a fast refusal the append and its removal could both land in
    // one microtask, before the assertion below ever polls for the bubble.
    server.hold();
    const input = screen.getByLabelText('Message to agent');
    await user.type(input, 'Rebase onto main');
    await user.click(screen.getByRole('button', { name: 'Send' }));

    expect(await within(transcript).findByText('Rebase onto main')).toBeInTheDocument();

    server.release();

    await waitFor(() =>
      expect(within(transcript).queryByText('Rebase onto main')).not.toBeInTheDocument(),
    );
    // The failed send keeps the text held, so the reader can retry.
    expect(input).toHaveValue('Rebase onto main');
  });

  it('sends over plain HTTP, where the browser withholds `crypto.randomUUID`', async () => {
    const own = Object.getOwnPropertyDescriptor(crypto, 'randomUUID');
    Object.defineProperty(crypto, 'randomUUID', { value: undefined, configurable: true });
    try {
      const user = userEvent.setup();
      const { server } = await renderApp();
      await openTaskSession(user);
      await settleOnSeed();

      await user.type(screen.getByLabelText('Message to agent'), 'Rebase onto main');
      await user.click(screen.getByRole('button', { name: 'Send' }));

      await waitFor(() => {
        const said = server.requests.find((r) => r.path.endsWith('/say'));
        expect(said?.body).toMatchObject({ text: 'Rebase onto main' });
      });
    } finally {
      if (own) Object.defineProperty(crypto, 'randomUUID', own);
      else delete (crypto as { randomUUID?: unknown }).randomUUID;
    }
  });
});

describe('compact first', () => {
  const NOW = Date.parse('2026-12-08T12:00:00Z');
  const minutesAgo = (m: number) => new Date(NOW - m * 60_000).toISOString();

  afterEach(() => {
    vi.useRealTimers();
  });

  /** NORT-9's agent, idle, with `contextTokens` and its last request `minutes` ago. */
  async function openIdle(
    contextTokens: number,
    minutes: number,
    state: 'idle' | 'exited' = 'idle',
  ) {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(NOW);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const { server } = await renderApp();
    server.change({ kind: 'agent', ids: ['d9a4c7f1'] }, (w) => {
      w.agents['d9a4c7f1'] = {
        ...w.agents['d9a4c7f1']!,
        state,
        contextTokens,
        lastRequestAt: minutesAgo(minutes),
      };
    });
    await openTaskSession(user);
    return { user, server };
  }

  const toggle = () => screen.queryByRole('switch', { name: 'Compact first' });

  it('is on at 100k once 58 minutes have passed since the last request', async () => {
    await openIdle(100_000, 58);
    await waitFor(() => expect(toggle()).toHaveAttribute('aria-checked', 'true'));
  });

  it('is off at 57 minutes, while the cache is still warm', async () => {
    await openIdle(100_000, 57);
    await waitFor(() => expect(toggle()).toHaveAttribute('aria-checked', 'false'));
  });

  it('is not offered under 100k, where a rebuild costs less than a compaction', async () => {
    await openIdle(99_999, 120);
    await settleOnSeed();
    expect(toggle()).toBeNull();
  });

  it('is not offered while the agent works, whose cache is warm', async () => {
    const { server } = await openIdle(150_000, 120);
    await waitFor(() => expect(toggle()).not.toBeNull());
    server.change({ kind: 'agent', ids: ['d9a4c7f1'] }, (w) => {
      w.agents['d9a4c7f1'] = { ...w.agents['d9a4c7f1']!, state: 'processing' };
    });
    await waitFor(() => expect(toggle()).toBeNull());
  });

  it('turns on by itself as the cache goes cold, and a user’s choice holds', async () => {
    const { user } = await openIdle(150_000, 57.5);
    await waitFor(() => expect(toggle()).toHaveAttribute('aria-checked', 'false'));
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    await waitFor(() => expect(toggle()).toHaveAttribute('aria-checked', 'true'));

    await user.click(toggle()!);
    act(() => {
      vi.advanceTimersByTime(10 * 60_000);
    });
    expect(toggle()).toHaveAttribute('aria-checked', 'false');
  });

  it('sends a say that compacts first when it is on', async () => {
    const { user, server } = await openIdle(150_000, 90);
    await waitFor(() => expect(toggle()).toHaveAttribute('aria-checked', 'true'));

    const tab = screen.getByTestId('session-tab');
    await user.type(within(tab).getByLabelText('Message to agent'), 'Next part');
    await user.click(within(tab).getByRole('button', { name: 'Send' }));

    await waitFor(() => {
      const said = server.requests.find((r) => r.path.endsWith('/say'));
      expect(said?.body).toEqual({ text: 'Next part', compact: true });
    });
  });

  it('resumes a Stopped session with the text and compact when it is on', async () => {
    const { user, server } = await openIdle(150_000, 90, 'exited');
    await waitFor(() => expect(toggle()).toHaveAttribute('aria-checked', 'true'));

    const tab = screen.getByTestId('session-tab');
    await user.type(within(tab).getByLabelText('Message to agent'), 'Next part');
    await user.click(within(tab).getByRole('button', { name: 'Send' }));

    await waitFor(() => {
      const resumed = server.requests.find((r) => r.path.endsWith('/resume'));
      expect(resumed?.body).toEqual({ text: 'Next part', compact: true });
    });
  });
});

describe('a Stopped session', () => {
  it('resumes with the message when the user sends one', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    exitAgent(server, 'd9a4c7f1');
    await openTaskSession(user);
    const input = screen.getByLabelText('Message to agent');
    await waitFor(() => expect(input).toBeEnabled());

    await user.type(input, 'Carry on with the rebase');
    await user.click(
      within(screen.getByTestId('session-tab')).getByRole('button', { name: 'Send' }),
    );

    await waitFor(() => {
      const resumed = server.requests.find((r) => r.path.endsWith('/resume'));
      expect(resumed?.body).toEqual({ text: 'Carry on with the rebase' });
    });
    expect(server.requests.some((r) => r.path.endsWith('/say'))).toBe(false);
  });
});

describe('the stop button', () => {
  // The expanded node has a Stop of its own: this is the session's.
  const sessionTab = () => within(screen.getByTestId('session-tab'));

  it('abandons the turn the agent is running, and keeps the agent', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    // NORT-9's agent is processing in the seed, so this one needs no mutation.
    await openTaskSession(user);
    const stop = sessionTab().getByRole('button', { name: 'Stop' });
    expect(stop).toHaveAttribute(
      'title',
      'Abandon the turn the agent is running. The agent stays alive.',
    );

    await user.click(stop);

    await waitFor(() =>
      expect(server.requests.find((r) => r.path.endsWith('/interrupt'))).toBeDefined(),
    );
    // Alive, not exited: an exited agent leaves Compact disabled, so this is
    // the assertion that separates Stop from the node card's Terminate.
    await waitFor(() => expect(compactItem()).not.toHaveAttribute('aria-disabled'));
    expect(sessionTab().getByRole('button', { name: 'Stop' })).toHaveAttribute(
      'title',
      'The agent is not running a turn.',
    );
  });

  it('is not offered once the agent is idle, which has no turn to abandon', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    server.change({ kind: 'agent', ids: ['d9a4c7f1'] }, (w) => {
      w.agents['d9a4c7f1'] = { ...w.agents['d9a4c7f1']!, state: 'idle' };
    });
    await openTaskSession(user);

    await waitFor(() => expect(sessionTab().getByRole('button', { name: 'Stop' })).toBeDisabled());
    expect(sessionTab().getByRole('button', { name: 'Stop' })).toHaveAttribute(
      'title',
      'The agent is not running a turn.',
    );
  });

  it('hides while a Decision shows, whose ask comes first', async () => {
    const user = userEvent.setup();
    await renderApp();
    // MAEL-52's agent is blocked on a question in the seed.
    clickNode('MAEL-52');
    await user.click(within(screen.getByRole('dialog')).getByRole('link', { name: 'Answer' }));
    await user.keyboard('{Escape}');

    expect(await sessionTab().findByTestId('decision')).toBeInTheDocument();
    expect(sessionTab().queryByRole('button', { name: 'Stop' })).toBeNull();

    // Put aside, the ask still comes first: Stop is back, but not to be pressed.
    await user.click(sessionTab().getByRole('button', { name: 'Answer later' }));
    const stop = sessionTab().getByRole('button', { name: 'Stop' });
    expect(stop).toBeDisabled();
    expect(stop).toHaveAttribute(
      'title',
      'The agent is waiting on you. Answer or deny the ask instead.',
    );
  });

  it('stays in the head of an exited agent whose Task bar has Resume first', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    exitAgent(server, 'd9a4c7f1');
    await openTaskSession(user);

    await waitFor(() =>
      expect(within(head()).getByRole('button', { name: 'Stop' })).toBeDisabled(),
    );
    expect(within(head()).queryByRole('button', { name: 'Resume' })).toBeNull();
    await user.click(within(head()).getByRole('button', { name: 'More session actions' }));
    expect(within(head()).queryByRole('group', { name: 'End the work' })).toBeNull();
  });

  it('gives way to Resume in the head of an exited agent of a built task, whose Task bar has none', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    exitAgent(server, 'd9a4c7f1');
    server.change({ kind: 'task', ids: ['NORT-9'] }, (w) => {
      w.tasks['NORT-9'] = { ...w.tasks['NORT-9']!, status: 'built' };
    });
    await openTaskSession(user);

    await waitFor(() =>
      expect(within(head()).getByRole('button', { name: 'Resume' })).toBeInTheDocument(),
    );
    // The end of work stays in the Task bar.
    await user.click(within(head()).getByRole('button', { name: 'More session actions' }));
    expect(within(head()).queryByRole('group', { name: 'End the work' })).toBeNull();
  });

  it('gives way to Resume and the end of work in the head of a session with no node', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    exitAgent(server, 'd9a4c7f1');
    await openTaskSession(user);
    // Off the desk, the session has no node and no Task bar row to carry its controls.
    await putAway(server, 'NORT-9');

    await waitFor(() =>
      expect(within(head()).getByRole('button', { name: 'Resume' })).toBeInTheDocument(),
    );
    expect(within(head()).queryByRole('button', { name: 'Stop' })).toBeNull();
    await user.click(within(head()).getByRole('button', { name: 'More session actions' }));
    const endOfWork = within(within(head()).getByRole('group', { name: 'End the work' }));
    // Dismiss leads, so each "and …" option reads as an option of it.
    const items = endOfWork.getAllByRole('menuitem');
    expect(items.map((i) => [i.getAttribute('aria-label'), i.hasAttribute('data-sub')])).toEqual([
      ['Dismiss', false],
      ['and close bravo', true],
      ['and shelve the branch', true],
      ['and trash the branch', true],
      ['and ignore the branch', true],
    ]);
  });

  it('is not offered to a subagent, which has no pipe of its own', async () => {
    const user = userEvent.setup();
    await renderApp();
    await openTaskSession(user);
    await user.click(screen.getByRole('link', { name: /Find every collation-sensitive query/ }));

    expect(sessionTab().queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument();
  });
});
