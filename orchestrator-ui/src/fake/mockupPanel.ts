import { session, type MockEntry } from '../../brand/mockups/desk-data.js';
import {
  changes as mockChanges,
  plan as mockPlan,
  type MockBlock,
  type MockCard,
} from '../../brand/mockups/views-data.js';
import type { Document } from '../protocol/documents';
import type { BranchCommit, FileDiff, FileGroup, WorktreeChanges } from '../protocol/entities';
import type {
  PermissionRequestItem,
  PlanReviewItem,
  QuestionItem,
  Transcript,
  TranscriptItem,
} from '../protocol/transcript';
import { makeDocument } from './fixtures';
import { T } from './seedWorld';

/**
 * The panel of the mockups, as fake data: the session of `desk-data.js` and the plan and
 * the changes of `views-data.js`. The fidelity check opens the same task's panel in the
 * app and in the mockup.
 */

/** The code mockups mark their syntax colours with tags such as `<k>`: the app colours its own. */
const plain = (text: string) => text.replace(/<\/?[a-z]>/g, '');

/** The session's transcript, one item for each mockup entry. */
export function mockupTranscript(): Transcript {
  const items = session.transcript.map((entry, i) =>
    itemOf(entry, `mock-${i}`, T(session.transcript.length - i)),
  );
  return { agentId: session.agent, items, truncatedBefore: false };
}

function itemOf(entry: MockEntry, id: string, ts: string): TranscriptItem {
  const say = (markdown: string, role: 'user' | 'assistant' = 'assistant'): TranscriptItem => ({
    id,
    ts,
    type: 'message',
    role,
    markdown,
  });
  const tool = (
    name: string,
    input: Record<string, unknown>,
    output: string,
    failed = false,
  ): TranscriptItem => ({
    id,
    ts,
    type: 'tool_call',
    toolUseId: `tu-${id}`,
    tool: name,
    input,
    status: failed ? 'error' : 'done',
    output,
  });
  switch (entry.kind) {
    case 'user':
      return say(entry.text, 'user');
    case 'low':
      return say(`<user-attention low>\n${entry.text}`);
    case 'high':
    case 'note':
      return say(entry.text);
    case 'tool':
      return tool('Bash', { command: entry.cmd }, entry.result, entry.failed);
    case 'doc':
      return tool(
        'Write',
        { file_path: `orchestrator-ui/brand/mockups/${entry.name}` },
        entry.meta,
      );
    case 'code':
      return tool(
        'Read',
        { file_path: entry.file },
        entry.lines.map(([, text]) => plain(text)).join('\n'),
      );
    case 'diff': {
      // A diff line keeps its sign in the mockup: the Edit has the two sides.
      const side = (drop: string) =>
        entry.lines
          .filter(([kind]) => kind !== drop)
          .map(([kind, text]) => (kind ? text.slice(1) : text))
          .join('\n');
      return tool(
        'Edit',
        { file_path: entry.file, old_string: side('a'), new_string: side('d') },
        '',
      );
    }
    case 'link':
      return say(`[${entry.title}](mael:task/maelstrom/${entry.id})`);
  }
}

/** A wait of the asks state: its attention kind, the words of its item, and its item. */
export interface MockupWait {
  kind: 'plan_review' | 'permission' | 'question';
  summary: string;
  item: PlanReviewItem | PermissionRequestItem | QuestionItem;
}

/**
 * The asks state of the session: what the agent said, then three waits. The first is the
 * plan review of `session.decision`; a permission and a question wait behind it.
 */
export function mockupWaits(planId: string): { said: TranscriptItem[]; waits: MockupWait[] } {
  const { decision } = session;
  const said = decision.said.map((markdown, i): TranscriptItem => ({
    id: `mock-said-${i}`,
    ts: T(0),
    type: 'message',
    role: 'assistant',
    markdown,
  }));
  const waits: MockupWait[] = [
    {
      kind: 'plan_review',
      summary: decision.wait,
      item: {
        id: 'mock-wait-plan',
        ts: T(0),
        type: 'plan_review',
        requestId: `req-${session.agent}`,
        documentId: planId,
      },
    },
    {
      kind: 'permission',
      summary: 'Screenshot the asks state',
      item: {
        id: 'mock-wait-perm',
        ts: T(0),
        type: 'permission_request',
        requestId: `req-${session.agent}-perm`,
        tool: 'Bash',
        input: { command: 'agent-browser screenshot desk.html#session=asks' },
        description: 'Screenshot the asks state',
        remember: 'Always allow Bash(agent-browser screenshot:*)',
      },
    },
    {
      kind: 'question',
      summary: 'Which view opens first?',
      item: {
        id: 'mock-wait-q',
        ts: T(0),
        type: 'question',
        requestId: `req-${session.agent}-q`,
        questions: [
          {
            question: 'Which view opens first?',
            header: 'View',
            multiSelect: false,
            options: [
              { label: 'Graph', description: 'The desk as lanes and nodes.' },
              { label: 'Kanban', description: 'The desk as columns of zones.' },
            ],
          },
        ],
      },
    },
  ];
  return { said, waits };
}

/** The plan's blocks as Markdown. */
function markdownOf(blocks: MockBlock[]): string {
  return blocks
    .map((block) => {
      switch (block[0]) {
        case 'h2':
          return `## ${block[1]}`;
        case 'h3':
          return `### ${block[1]}`;
        case 'p':
          return block[1];
        case 'quote':
          return `> ${block[1]}`;
        case 'ul':
          return block[1].map((item) => `- ${item}`).join('\n');
        case 'table': {
          const row = (cells: string[]) => `| ${cells.join(' | ')} |`;
          return [row(block[1]), row(block[1].map(() => '---')), ...block[2].map(row)].join('\n');
        }
        case 'code':
          return `\`${block[1]}\`\n\n\`\`\`\n${block[2].join('\n')}\n\`\`\``;
      }
    })
    .join('\n\n');
}

/** The plan at its mockup version, awaiting review, and the versions before it. */
export function mockupPlan(taskId: string): { latest: Document; earlier: Document[] } {
  const id = `plan-${mockPlan.task}`;
  const latest = makeDocument({
    id,
    agentId: session.agent,
    taskId,
    kind: 'plan',
    title: mockPlan.title,
    markdown: markdownOf(mockPlan.blocks),
    version: mockPlan.version,
    status: 'awaiting-review',
    source: { type: 'stored', name: 'plan' },
    group: { id, title: mockPlan.title, position: 0 },
  });
  const earlier = Array.from({ length: mockPlan.version - 1 }, (_, i) => ({
    ...latest,
    version: i + 1,
    status: 'changes-requested' as const,
  }));
  return { latest, earlier };
}

const STATUS: Record<MockCard['status'], FileDiff['status']> = {
  A: 'added',
  M: 'modified',
  D: 'deleted',
};

/** A card's rows as hunks. A gap is not data: the app draws one between two hunks. */
function hunksOf(card: MockCard | undefined): FileDiff['hunks'] {
  const hunks: FileDiff['hunks'] = [];
  for (const [kind, ...rest] of card?.rows ?? []) {
    if (kind === 'gap') continue;
    if (kind === 'hunk') {
      hunks.push({ header: String(rest[0]), range: { start: 0, end: 0 }, lines: [] });
      continue;
    }
    const [oldLine, newLine, text] = rest;
    const hunk = hunks.at(-1)!;
    hunk.lines.push({
      kind: kind === 'a' ? 'add' : kind === 'd' ? 'remove' : 'context',
      text: plain(String(text)),
      oldLine: oldLine === '' ? null : Number(oldLine),
      newLine: newLine === '' ? null : Number(newLine),
    });
  }
  for (const hunk of hunks) {
    const lines = hunk.lines.flatMap((l) => (l.newLine === null ? [] : [l.newLine]));
    hunk.range = { start: Math.min(...lines), end: Math.max(...lines) };
  }
  return hunks;
}

/** The changeset of the mockup: its commits, and one diff of its groups for every rev. */
export function mockupChanges(): {
  changes: WorktreeChanges;
  diffs: Record<string, FileDiff[]>;
  groups: Record<string, FileGroup[]>;
} {
  const files = mockChanges.groups.flatMap((g) =>
    g.files.map(([status, path, additions, deletions]): FileDiff => {
      const card = mockChanges.cards.find((c) => c.path === path && !c.pinned);
      return {
        path,
        oldPath: null,
        status: STATUS[status],
        binary: false,
        additions,
        deletions,
        truncated: false,
        shebang: null,
        navigable: false,
        hunks: hunksOf(card),
      };
    }),
  );
  const groups = mockChanges.groups.map((g) => ({
    name: g.name,
    collapsed: false,
    paths: g.files.map(([, path]) => path),
  }));
  // The server sends the commits oldest first; the mockup lists them newest first.
  const commits = [...mockChanges.commits].reverse().map(([sha, subject], i): BranchCommit => ({
    sha: sha.padEnd(40, '0'),
    shortSha: sha.slice(0, 7),
    subject,
    body: '',
    author: 'Claude',
    date: T(300 - i * 40),
    filesChanged: files.length,
  }));
  const revs = ['branch', ...commits.map((c) => c.sha)];
  return {
    changes: { dirtyFiles: [], commits },
    diffs: Object.fromEntries(revs.map((rev) => [rev, files])),
    groups: Object.fromEntries(revs.map((rev) => [rev, groups])),
  };
}
