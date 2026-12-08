import { createElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient } from '@tanstack/react-query';
import { ApiProvider } from '../api/ApiProvider';
import { createApiClient } from '../api/http';
import { Transcript } from './Transcript';
import type * as AgentMessageModule from './cards/AgentMessage';
import { askReason } from './cards/decision';
import { classifyToolCall } from './toolCards';
import { makePlanReview } from '../fake/fixtures';
import { goldenItems } from '../test/goldens';
import type { TranscriptItem } from '../protocol/transcript';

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

const raisesAWait = (item: TranscriptItem) =>
  item.type === 'tool_call' && classifyToolCall(item) === 'wait';

/** One message. The id doubles as the body, so a row names itself. */
const said = (
  id: string,
  ts: string,
  { role = 'assistant', markdown = id }: { role?: 'user' | 'assistant'; markdown?: string } = {},
): TranscriptItem => ({
  id,
  ts,
  type: 'message',
  role,
  markdown,
});

describe('Transcript', () => {
  it('shows an unsupported Codex event as expandable JSON', () => {
    const item: TranscriptItem = {
      id: 'item-raw' as TranscriptItem['id'],
      ts: '2026-09-01T00:00:00Z',
      type: 'raw_event',
      method: 'item/started',
      params: { threadId: 'thread-1', item: { type: 'agentMessage' } },
    };

    render(<Transcript items={[item]} truncatedBefore={false} />);

    expect(screen.getByTestId('raw-event')).toHaveTextContent(
      'Codex · item/started{ "threadId": "thread-1"',
    );
  });

  it('renders one card per item of a normalised fixture, in order and typed by item', () => {
    const items = goldenItems('plan-review.jsonl');
    render(<Transcript items={items} truncatedBefore={false} />);
    const kinds = screen
      .getAllByTestId('transcript-card')
      .map((c) => c.getAttribute('data-item-type'));
    // The call that raises a wait draws nothing, so it takes no row of its own.
    expect(kinds).toEqual(items.filter((i) => !raisesAWait(i)).map((i) => i.type));
    expect(kinds).toEqual(
      expect.arrayContaining(['tool_call', 'plan_review', 'permission_request', 'turn_result']),
    );
  });

  it('registers a tool call as machinery and a plain message as prose, in item order', () => {
    // This rule has no test today, and a shell item once drew one register
    // while the CSS spaced it as the other — exactly what keying both off one
    // computed value, read as `data-register`, is meant to prevent.
    render(
      <Transcript
        truncatedBefore={false}
        items={[
          said('m1', '', { markdown: 'Free port 342 before you retry.' }),
          {
            id: 't1',
            ts: '',
            type: 'tool_call',
            toolUseId: 't1',
            tool: 'Bash',
            input: { command: 'mael env list' },
            status: 'done',
          },
          said('m2', '', { markdown: 'Done.' }),
          {
            id: 'ms1',
            ts: '',
            type: 'milestone',
            name: 'built',
            recognised: true,
            deltaTokens: 95_000,
            costDelta: 2.1,
          },
        ]}
      />,
    );
    const registers = screen
      .getAllByTestId('transcript-card')
      .map((c) => c.getAttribute('data-register'));
    expect(registers).toEqual(['prose', 'machinery', 'prose', 'machinery']);
  });

  it('an all-low agent message registers as machinery; a mixed one registers as prose', () => {
    render(
      <Transcript
        truncatedBefore={false}
        items={[
          said('m1', '', { markdown: '<user-attention low>\nChecking the allocator first.' }),
          said('m2', '', {
            markdown: 'Free port 342.\n\n<user-attention low>\nChecking the allocator first.',
          }),
          // Codex writes the text on the tag's line.
          said('m3', '', { markdown: '<user-attention low>Checking the allocator first.' }),
        ]}
      />,
    );
    const cards = screen.getAllByTestId('transcript-card');
    expect(cards[0]).toHaveAttribute('data-register', 'machinery');
    expect(cards[1]).toHaveAttribute('data-register', 'prose');
    expect(cards[2]).toHaveAttribute('data-register', 'machinery');
  });

  it('draws no visible role label, agent or you, on any message', () => {
    render(
      <Transcript
        truncatedBefore={false}
        items={[
          said('m1', '', { role: 'user', markdown: 'Free it.' }),
          said('m2', '', { markdown: 'Done.' }),
        ]}
      />,
    );
    // The deleted label rendered these exact lowercase strings as their own
    // visible text node; the uppercase look came from CSS alone, which
    // `textContent` never sees, so the check must match the removed markup,
    // not its paint. `ignore: '.srOnly'` excludes the user turn's intended,
    // screen-reader-only "you" — that one is meant to survive.
    for (const word of ['you', 'agent']) {
      expect(screen.queryByText(word, { exact: true, ignore: '.srOnly' })).toBeNull();
    }
  });

  it('ends a turn with how it went and how long, and leaves the money to the header', () => {
    // `costUsd` on a turn is the session's total, not the turn's. The header
    // says it once; see `docs/dev/orchestrator-ui.md`.
    const items = goldenItems('normal-turn.jsonl');
    render(<Transcript items={items} truncatedBefore={false} />);
    const [line] = screen
      .getAllByTestId('transcript-card')
      .filter((c) => c.getAttribute('data-item-type') === 'turn_result');
    expect(line).toHaveTextContent('turn success · 3.4s');
  });

  it('leaves no empty row where the call that raised a wait would have drawn', () => {
    const items = goldenItems('plan-review.jsonl');
    expect(items.some(raisesAWait)).toBe(true);
    render(<Transcript items={items} truncatedBefore={false} />);
    // An empty wrapper still takes a gap slot, so the hole is as visible as the dump was.
    for (const card of screen.getAllByTestId('transcript-card')) {
      expect(card).not.toBeEmptyDOMElement();
    }
  });

  it('draws no row for a live wait: the Decision at the session foot holds it', () => {
    const items = goldenItems('plan-review.jsonl');
    const wait = items.find((i) => i.type === 'plan_review')!;
    const requestId = (wait as { requestId: string }).requestId;
    const { rerender } = render(<Transcript items={items} truncatedBefore={false} />);
    const plans = () => document.querySelectorAll('[data-item-type="plan_review"]');
    expect(plans()).toHaveLength(1);
    rerender(<Transcript items={items} truncatedBefore={false} liveRequestIds={[requestId]} />);
    expect(plans()).toHaveLength(0);
  });

  it('marks the gutter only where the minute moved, so the column is a timeline', () => {
    // Stamped against the real clock, because `Transcript` reads `useNow` itself
    // and `clockTime` prints a bare date once a moment is a week old — which
    // would collapse all three marks to one day and hide the minute rule.
    //
    // Floored to a minute boundary first: from an arbitrary instant, a +44s
    // offset would cross into the next minute for most of every minute, and the
    // test would fail on the clock rather than on the rule.
    const base = Math.floor((Date.now() - 5 * 60_000) / 60_000) * 60_000;
    const at = (offsetMs: number) => new Date(base + offsetMs).toISOString();
    render(
      <Transcript
        truncatedBefore={false}
        items={[said('m1', at(4_000)), said('m2', at(48_000)), said('m3', at(62_000))]}
      />,
    );
    const printed = screen
      .getAllByTestId('transcript-card')
      .map((c) => within(c).queryByTestId('item-time')?.textContent ?? '');
    // Two marks for three items: the second says nothing new.
    expect(printed[0]).not.toBe('');
    expect(printed[1]).toBe('');
    expect(printed[2]).not.toBe('');
    expect(printed[2]).not.toBe(printed[0]);
  });

  it('leaves the gutter empty for an item that carries no time', () => {
    render(
      <Transcript
        truncatedBefore={false}
        items={[{ id: 'm1', ts: '', type: 'message', role: 'assistant', markdown: 'hi' }]}
      />,
    );
    expect(screen.queryByTestId('item-time')).toBeNull();
  });

  it('carries the machine-readable instant and the full time on the mark', () => {
    render(
      <Transcript
        truncatedBefore={false}
        items={[
          {
            id: 'm1',
            ts: '2026-09-05T07:31:04Z',
            type: 'message',
            role: 'assistant',
            markdown: 'hi',
          },
        ]}
      />,
    );
    const time = screen.getByTestId('item-time');
    expect(time.tagName).toBe('TIME');
    expect(time).toHaveAttribute('datetime', '2026-09-05T07:31:04Z');
  });

  it('the item that draws nothing takes no mark and does not move the run', () => {
    const skipped: TranscriptItem = {
      id: 'w1',
      // An hour later, so a mark here would be unmistakable.
      ts: '2026-09-05T08:31:00Z',
      type: 'tool_call',
      toolUseId: 'w1',
      tool: 'AskUserQuestion',
      input: {},
      status: 'running',
    };
    expect(raisesAWait(skipped)).toBe(true);
    render(
      <Transcript
        truncatedBefore={false}
        items={[said('m1', '2026-09-05T07:31:04Z'), skipped, said('m2', '2026-09-05T07:31:48Z')]}
      />,
    );
    // The skipped item's hour never appears, and the message after it still
    // reads as the same minute as the one before.
    expect(screen.getAllByTestId('item-time')).toHaveLength(1);
  });

  it('shows a Bash command on its row and with its output, and a Write as its content; only a failure shows a result', () => {
    render(<Transcript items={goldenItems('plan-review.jsonl')} truncatedBefore={false} />);
    const cards = screen.getAllByTestId('transcript-card');
    const bash = cards.find((c) => c.querySelector('[data-tool-kind="bash"]'))!;
    // The row names the command that ran, not the agent's description of it.
    expect(bash.querySelector('summary')).toHaveTextContent(
      /ls -ld \/Users\/sminnee\/.claude\/plans/,
    );
    // The description moves to the row's tooltip.
    expect(bash.querySelector('summary [title]')).toHaveAttribute(
      'title',
      'Bash · Check plans directory permissions',
    );
    expect(
      within(bash).getByText(/\$ ls -ld \/Users\/sminnee\/.claude\/plans/),
    ).toBeInTheDocument();
    const failedWrite = cards.find(
      (c) => c.querySelector('[data-tool-kind="write"][data-status="error"]') !== null,
    )!;
    // The row shows the failed result, in Seal; the body still holds it in full.
    expect(within(failedWrite).getByTestId('tool-result')).toHaveTextContent(
      /EPERM: operation not permitted/,
    );
    const write = cards.find((c) =>
      c.querySelector('[data-tool-kind="write"][data-status="done"]'),
    )!;
    expect(within(write).getByText('hi')).toBeInTheDocument();
    // A passed call says nothing of how it went.
    expect(within(write).queryByTestId('tool-result')).toBeNull();
    expect(within(bash).queryByTestId('tool-result')).toBeNull();
    expect(bash.querySelector('summary')).not.toHaveTextContent(/done/);
  });

  it("shows an Edit as diff rows, its path once on the row, in the edited file's syntax colour", async () => {
    render(
      <Transcript
        truncatedBefore={false}
        items={[
          {
            id: 'e1',
            ts: '',
            type: 'tool_call',
            toolUseId: 'e1',
            tool: 'Edit',
            input: { file_path: 'a.py', old_string: 'x = 1\n', new_string: 'x = 2\n' },
            status: 'done',
          },
        ]}
      />,
    );
    const rows = screen.getAllByTestId('diff-row');
    expect(rows.map((r) => r.getAttribute('data-kind'))).toEqual(['remove', 'add']);
    expect(screen.getByRole('group').querySelector('summary')).toHaveTextContent('a.py');
    expect(screen.queryByTestId('diff-path')).toBeNull();
    await waitFor(() =>
      screen
        .getAllByTestId('diff-row')
        .forEach((row) => expect(row).toHaveAttribute('data-highlighted')),
    );
  });

  it("shows an opened Write's content in the written file's syntax colour", async () => {
    render(
      <Transcript
        truncatedBefore={false}
        items={[
          {
            id: 'w1',
            ts: '',
            type: 'tool_call',
            toolUseId: 'w1',
            tool: 'Write',
            input: { file_path: 'b.py', content: 'x = 1\ny = 2\n' },
            status: 'done',
          },
        ]}
      />,
    );
    const rows = screen.getAllByTestId('diff-row');
    expect(rows.map((r) => r.getAttribute('data-kind'))).toEqual(['context', 'context']);
    await waitFor(() => rows.forEach((row) => expect(row).toHaveAttribute('data-highlighted')));
  });

  it('a plan review nothing answered no longer claims to await review', () => {
    render(<Transcript truncatedBefore={false} items={[makePlanReview({ stale: true })]} />);
    expect(screen.getByText('no longer pending')).toBeInTheDocument();
    expect(screen.queryByText('awaiting review')).toBeNull();
  });

  it("a denied plan review shows the operator's reason", () => {
    render(
      <Transcript
        truncatedBefore={false}
        items={[makePlanReview({ decision: 'deny', reason: 'Split the store first.' })]}
      />,
    );
    expect(screen.getByText('deny')).toBeInTheDocument();
    expect(screen.getByTestId('plan-reason')).toHaveTextContent('Split the store first.');
  });

  it('an asked plan review shows the question alone, as asked', () => {
    render(
      <Transcript
        truncatedBefore={false}
        items={[makePlanReview({ decision: 'deny', reason: askReason('Why two stores?') })]}
      />,
    );
    expect(screen.getByText('asked')).toBeInTheDocument();
    expect(screen.queryByText('deny')).toBeNull();
    expect(screen.getByTestId('plan-reason')).toHaveTextContent(/^youWhy two stores\?$/);
  });

  it('a gap says how many events the host dropped there', () => {
    render(
      <Transcript
        truncatedBefore={false}
        items={[{ id: 'g1', ts: '', type: 'gap', droppedEvents: 12 }]}
      />,
    );
    expect(screen.getByTestId('gap')).toHaveTextContent('12 earlier events were dropped here.');
  });

  it('a skill body is folded away behind the skill name', () => {
    render(
      <Transcript
        truncatedBefore={false}
        items={[
          {
            id: 's1',
            ts: '',
            type: 'skill',
            skill: 'mael',
            markdown: '# Skill heading\n\nThe conventions this file carries.',
          },
        ]}
      />,
    );
    const card = screen.getByTestId('skill');
    expect(card).not.toHaveAttribute('open');
    expect(within(card).getByText('mael')).toBeInTheDocument();
    expect(card).toHaveTextContent('The conventions this file carries.');
  });

  it('a task notification keeps its summary and drops the plumbing around it', () => {
    // The reported shape, from the golden: the turn also carried a task id, a
    // tool-use id and a path on the agent's host. None of them address
    // anything the reader can open from here, so the line must not print them.
    const items = goldenItems('string-content-turn.jsonl');
    render(<Transcript items={items} truncatedBefore={false} />);
    const [, background] = screen.getAllByTestId('task-notification');
    expect(background).toHaveTextContent(
      'Background command "Run the Python gate after doc edits" completed (exit code 0)',
    );
    for (const address of ['b7ypbbna6', 'toolu_', '/private/tmp']) {
      expect(background).not.toHaveTextContent(address);
    }
  });

  it('an external event renders its source and type over its body', () => {
    render(
      <Transcript
        truncatedBefore={false}
        items={[
          {
            id: 'ev1',
            ts: '',
            type: 'external_event',
            source: 'github',
            eventType: 'pr.checks_failed',
            attrs: { pr: '118', head: 'abc1234' },
            markdown: 'CI failed on PR #118 at abc1234.',
          },
        ]}
      />,
    );
    const block = screen.getByTestId('external-event');
    expect(block).toHaveTextContent('github · pr.checks_failed');
    expect(block).toHaveTextContent('CI failed on PR #118 at abc1234.');
  });

  it('a shell command renders as a command and its output', () => {
    render(
      <Transcript
        truncatedBefore={false}
        items={[
          {
            id: 'sh1',
            ts: '',
            type: 'shell',
            command: 'git status',
            output: 'on main',
            status: 'done',
          },
        ]}
      />,
    );
    const card = screen.getByTestId('transcript-card');
    expect(card).toHaveTextContent('git status');
    expect(card).toHaveTextContent('on main');
  });

  it('a tagged message renders as a message, with the tag stripped out of it', () => {
    const items = goldenItems('document-both.jsonl');
    render(<Transcript items={items} truncatedBefore={false} />);
    const card = screen
      .getAllByTestId('transcript-card')
      .find((c) => c.getAttribute('data-item-type') === 'message')!;
    expect(within(card).getByText(/Two things to look at/)).toBeInTheDocument();
    expect(card.textContent).not.toContain('doc-file');
    expect(card.textContent).not.toContain('release-note.md');
  });

  it('an agent message marks quiet self-talk apart from the prose around it', () => {
    // CSS is invisible to vitest, so the rank is asserted as structure: the
    // Quiet self-talk is its own element, and the prose either side stays in
    // the message rather than being swallowed by it.
    render(
      <Transcript
        truncatedBefore={false}
        items={[
          said('m1', '', {
            markdown:
              'Free port 342 before you retry.\n\n<user-attention low>\nChecking the allocator first.\n\n<user-attention high>\nThen I will re-run the suite.',
          }),
        ]}
      />,
    );
    const card = screen.getByTestId('transcript-card');
    const quiet = within(card).getByTestId('quiet');
    expect(quiet).toHaveTextContent('Checking the allocator first.');
    expect(within(card).getByText(/Free port 342 before you retry/)).toBeInTheDocument();
    expect(within(card).getByText(/Then I will re-run the suite/)).toBeInTheDocument();
    // The surrounding prose is not part of the quiet self-talk.
    expect(quiet).not.toHaveTextContent('Free port 342 before you retry');
    // Shown in full: no clamp to open.
    expect(within(card).queryByRole('button', { name: /Show/ })).toBeNull();
  });

  it('an untagged agent message still renders its prose', () => {
    render(
      <Transcript
        truncatedBefore={false}
        items={[said('m1', '', { markdown: 'No quiet block here, just the working commentary.' })]}
      />,
    );
    const card = screen.getByTestId('transcript-card');
    expect(within(card).queryByTestId('quiet')).toBeNull();
    expect(within(card).getByText(/just the working commentary/)).toBeInTheDocument();
  });

  it('an image an agent showed renders as a picture in its message', () => {
    const items = goldenItems('image-worktree.jsonl');
    render(<Transcript items={items} truncatedBefore={false} />);
    const card = screen
      .getAllByTestId('transcript-card')
      .find((c) => c.getAttribute('data-item-type') === 'message')!;
    // The exact ref the Python golden recorded. A substring match would pass
    // through a change to the id, so it would not show the two agreeing.
    expect(within(card).getByAltText('The failing dialog')).toHaveAttribute(
      'src',
      '/api/files/ag1-2-shot.png',
    );
    // The prose either side of the picture is kept, and no tag syntax shows.
    expect(within(card).getByText(/Here is the failing dialog/)).toBeInTheDocument();
    expect(card.textContent).not.toContain('<image');
  });

  describe('an image read', () => {
    const PNG = new TextEncoder().encode('png-bytes');
    const hashOf = async (bytes: Uint8Array<ArrayBuffer>) =>
      Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (b) =>
        b.toString(16).padStart(2, '0'),
      ).join('');
    const readItem = (image: { url: string | null; sha256: string | null }): TranscriptItem => ({
      id: 'read-1' as TranscriptItem['id'],
      ts: '2026-09-01T10:00:00Z',
      type: 'tool_call',
      toolUseId: 'tu-read',
      tool: 'Read',
      input: { file_path: '/w/docs/shot.png' },
      status: 'done',
      output: '',
      image,
    });
    /** The transcript, with `/api/files` answering `reply`. */
    const renderRead = (item: TranscriptItem, reply: () => Response) => {
      const fetchMock = vi.fn(async () => reply());
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(
        <ApiProvider api={createApiClient({ fetch: fetchMock })} queryClient={queryClient}>
          <Transcript items={[item]} truncatedBefore={false} />
        </ApiProvider>,
      );
      return fetchMock;
    };
    const png = (bytes: Uint8Array<ArrayBuffer>) => () =>
      new Response(bytes, { headers: { 'content-type': 'image/png' } });
    const open = () => {
      const details = document.querySelector<HTMLDetailsElement>('[data-tool-kind="read"]')!;
      details.open = true;
      fireEvent(details, new Event('toggle'));
      return details;
    };

    it('a folded image read fetches nothing; opening it shows the file', async () => {
      const fetchMock = renderRead(
        readItem({ url: '/api/files/f1', sha256: await hashOf(PNG) }),
        png(PNG),
      );
      expect(fetchMock).not.toHaveBeenCalled();
      const card = open();
      const img = await within(card).findByAltText('shot.png');
      expect(img.getAttribute('src')).toMatch(/^data:image\/png;base64,/);
      expect(fetchMock).toHaveBeenCalledWith('/api/files/f1', expect.anything());
      expect(card.textContent).not.toContain('Changed since');
    });

    it('an image read whose file changed says so above the picture', async () => {
      renderRead(
        readItem({ url: '/api/files/f1', sha256: await hashOf(PNG) }),
        png(new TextEncoder().encode('other-bytes')),
      );
      const card = open();
      const note = await within(card).findByText('Changed since the agent read it.');
      const img = within(card).getByAltText('shot.png');
      expect(note.compareDocumentPosition(img) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('an image the host resized has no hash, so it is never called changed', async () => {
      renderRead(readItem({ url: '/api/files/f1', sha256: null }), png(PNG));
      const card = open();
      await within(card).findByAltText('shot.png');
      expect(card.textContent).not.toContain('Changed since');
    });

    it('an image read the registry refused says why there is no picture', async () => {
      const fetchMock = renderRead(readItem({ url: null, sha256: await hashOf(PNG) }), png(PNG));
      const card = open();
      expect(card.textContent).toContain('outside the worktree or no longer on disk');
      expect(within(card).queryByRole('img')).not.toBeInTheDocument();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('an image read whose file is gone says so', async () => {
      renderRead(
        readItem({ url: '/api/files/f1', sha256: await hashOf(PNG) }),
        () =>
          new Response(JSON.stringify({ error: { code: 'unknown_id', message: 'No file f1' } }), {
            status: 404,
          }),
      );
      const card = open();
      expect(await within(card).findByText('This image is no longer on disk.')).toBeInTheDocument();
    });
  });

  it('an image the agent may not show says so instead of breaking', () => {
    const items = goldenItems('image-escaping.jsonl');
    render(<Transcript items={items} truncatedBefore={false} />);
    const card = screen
      .getAllByTestId('transcript-card')
      .find((c) => c.getAttribute('data-item-type') === 'message')!;
    // No thumbnail button: the refused image reaches none of the lightbox path.
    expect(within(card).queryByRole('button')).not.toBeInTheDocument();
    expect(card.textContent).toContain('could not be shown');
  });

  it('an append draws the new row alone, not every row again', () => {
    const items = ['m1', 'm2', 'm3', 'm4', 'm5'].map((id) => said(id, '2026-09-01T10:00:00Z'));
    agentMessageDraws.count = 0;
    const { rerender } = render(<Transcript items={items} truncatedBefore={false} />);
    expect(agentMessageDraws.count).toBe(5);
    rerender(
      <Transcript items={[...items, said('m6', '2026-09-01T10:00:00Z')]} truncatedBefore={false} />,
    );
    expect(agentMessageDraws.count).toBe(6);
  });

  it('draws only the window it was given, and offers the rest behind a button', () => {
    const items = Array.from({ length: 120 }, (_, i) => said(`m${i}`, '2026-09-05T07:31:04Z'));
    render(
      <Transcript
        items={items.slice(70)}
        truncatedBefore={false}
        hiddenCount={70}
        revealSize={50}
      />,
    );
    expect(screen.getAllByTestId('transcript-card')).toHaveLength(50);
    // 70 are held back, but a click reveals one window of them. The button
    // names the act, not the remainder.
    expect(screen.getByRole('button', { name: 'Show 50 earlier events' })).toBeInTheDocument();
  });

  it('offers only what is left when fewer than a window remain above', () => {
    const items = Array.from({ length: 30 }, (_, i) => said(`m${i}`, '2026-09-05T07:31:04Z'));
    render(
      <Transcript
        items={items.slice(20)}
        truncatedBefore={false}
        hiddenCount={20}
        revealSize={50}
      />,
    );
    // The last click opens the rest, so here the two figures agree.
    expect(screen.getByRole('button', { name: 'Show 20 earlier events' })).toBeInTheDocument();
  });

  it('offers nothing once the whole transcript is on screen', () => {
    const items = Array.from({ length: 3 }, (_, i) => said(`m${i}`, '2026-09-05T07:31:04Z'));
    render(<Transcript items={items} truncatedBefore={false} hiddenCount={0} />);
    expect(screen.queryByRole('button', { name: /earlier events/ })).toBeNull();
  });

  it('keeps the two notes distinct, because they say different things', () => {
    // `truncatedBefore` means events that exist nowhere; the button means events
    // that exist and are one click away. Both can be true at once.
    const items = Array.from({ length: 60 }, (_, i) => said(`m${i}`, '2026-09-05T07:31:04Z'));
    render(<Transcript items={items.slice(10)} truncatedBefore hiddenCount={10} />);
    const note = screen.getByText('Earlier events were not kept.');
    const button = screen.getByRole('button', { name: 'Show 10 earlier events' });
    expect(note).toBeInTheDocument();
    // The lost events are older than the ones a click would reveal, so the note
    // reads above the button. `compareDocumentPosition` is tree order, which
    // jsdom does implement, where layout order is beyond it.
    expect(note.compareDocumentPosition(button)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('asks for more when the button is clicked', () => {
    const onShowMore = vi.fn();
    const items = Array.from({ length: 60 }, (_, i) => said(`m${i}`, '2026-09-05T07:31:04Z'));
    render(
      <Transcript
        items={items.slice(10)}
        truncatedBefore={false}
        hiddenCount={10}
        onShowMore={onShowMore}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Show 10 earlier events' }));
    expect(onShowMore).toHaveBeenCalled();
  });

  it('keeps drawing the rest of the transcript when one card throws', () => {
    // A transcript draws whatever an agent wrote. Without a boundary per card,
    // one bad item unmounts the whole app and the operator loses the board.
    const exploding = {
      id: 'bad',
      ts: '',
      type: 'message',
      role: 'assistant',
      // `markdown` is a string everywhere else; a non-string reaches
      // react-markdown and throws during render.
      markdown: { not: 'a string' },
    } as unknown as TranscriptItem;
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      render(
        <Transcript
          truncatedBefore={false}
          items={[
            said('m1', '', { markdown: 'before' }),
            exploding,
            said('m2', '', { markdown: 'after' }),
          ]}
        />,
      );
      expect(screen.getByTestId('card-error')).toBeInTheDocument();
      expect(screen.getByText('before')).toBeInTheDocument();
      expect(screen.getByText('after')).toBeInTheDocument();
    } finally {
      errors.mockRestore();
    }
  });

  it('a denied permission shows its decision', () => {
    render(<Transcript items={goldenItems('permission-denied.jsonl')} truncatedBefore={false} />);
    const card = screen
      .getAllByTestId('transcript-card')
      .find((c) => c.querySelector('[data-tool-kind="bash"]'))!;
    expect(within(card).getByTestId('tool-result')).toHaveTextContent(/^denied$/);
  });
});

describe('the milestone bar', () => {
  const reached = (name: string, recognised = true): TranscriptItem => ({
    id: `item-${name}` as TranscriptItem['id'],
    ts: '2026-09-01T00:00:00Z',
    type: 'milestone',
    name,
    recognised,
    deltaTokens: 95_000,
    costDelta: 2.1,
  });

  it('says which stage closed and what that stage cost', () => {
    // The delta, never the running total: "which stage was expensive" is the
    // reading the ledger exists to give.
    render(<Transcript items={[reached('built')]} truncatedBefore={false} />);
    expect(screen.getByTestId('milestone')).toHaveTextContent('built · 95k · $2.10');
  });

  it('flags a name the flow does not declare, and does not light the rule for it', () => {
    // Never dropped — a typo must be visible. But an undeclared name has
    // closed no stage anyone can price, so it does not take the lit rule.
    render(<Transcript items={[reached('deployed', false)]} truncatedBefore={false} />);
    const bar = screen.getByTestId('milestone');
    expect(bar).toHaveTextContent('deployed (?)');
    expect(bar).toHaveAttribute('data-recognised', 'false');
  });

  it('says only the stage when the stage spent nothing', () => {
    // A stage reached twice deltas to zero against the row before it, which
    // is a real ledger state. `· 0k · $0.00` would read as a measurement.
    const item = { ...reached('built'), deltaTokens: 0, costDelta: 0 };
    render(<Transcript items={[item]} truncatedBefore={false} />);
    expect(screen.getByTestId('milestone')).toHaveTextContent(/^built$/);
  });
});

describe('tool cards', () => {
  it('start closed, whatever the tool, and one opens on its summary', () => {
    const items = goldenItems('subagent-turn.jsonl');
    render(<Transcript items={items} truncatedBefore={false} />);
    const cards = document.querySelectorAll('details');
    expect(cards.length).toBeGreaterThan(0);
    for (const card of cards) expect(card).not.toHaveAttribute('open');
    const first = cards[0]!;
    fireEvent.click(first.querySelector('summary')!);
    expect(first).toHaveAttribute('open');
    expect(within(first).getByText(/"subagent_type"/)).toBeInTheDocument();
  });
});
