import type { TranscriptItem } from '../protocol/transcript';
import type { TranscriptItemId } from '../protocol/ids';

/**
 * A transcript to look at without a server.
 *
 * The panel's hardest problems are visual — how prose ranks against tool calls,
 * how a run of calls reads, where a long document wraps — and jsdom computes no
 * layout, so tests cannot answer them. These items let a story draw the real
 * components at real widths in both colour schemes.
 *
 * Keep them plausible. A fixture of `foo`/`bar` proves the CSS parses; one that
 * reads like a real session is what shows whether the transcript is legible.
 */

let n = 0;
const at = (minute: number) => `2026-09-07T09:${String(minute).padStart(2, '0')}:00.000Z`;
const id = () => `item-${(n += 1)}` as TranscriptItemId;

const say = (markdown: string, minute: number, role: 'user' | 'assistant' = 'assistant') =>
  ({ id: id(), ts: at(minute), type: 'message', role, markdown }) satisfies TranscriptItem;

const ran = (tool: string, input: Record<string, unknown>, minute: number, output?: string) =>
  ({
    id: id(),
    ts: at(minute),
    type: 'tool_call',
    toolUseId: `tu-${n}`,
    tool,
    input,
    status: 'done',
    output,
  }) satisfies TranscriptItem;

/**
 * A turn caught while the agent writes its answer. The last item is a partial
 * message, cut where a chunk would cut it: inside a list item.
 */
export const partialTranscript: TranscriptItem[] = [
  say('Why does the index read stale rows after a rebase?', 30, 'user'),
  ran('Bash', { description: 'Read the index reader', command: 'sed -n 1,80p task_index.py' }, 30),
  {
    ...say(
      'The reader trusts the stamp, and a rebase moves HEAD without moving the stamp.\n\n' +
        'Two things follow:\n\n' +
        '- every row the rebase rewrote keeps its old metadata\n' +
        '- the next scan sees a matching stamp and',
      31,
    ),
    partial: true,
  },
];

/** Prose and tool calls interleaved: the case the panel is built around. */
export const mixedTranscript: TranscriptItem[] = [
  say('Let me check what the userforms model actually carries before I plan the import.', 9),
  ran(
    'Bash',
    { description: 'Check userforms usage in app', command: 'grep -rn EditableFormField' },
    9,
    'app/src/Page.php:12',
  ),
  ran(
    'Read',
    { file_path: 'app/src/SplitFormBlock.php' },
    9,
    'class SplitFormBlock extends BaseElement',
  ),
  ran('Grep', { query: 'ParentClass', description: 'Find the polymorphic workaround' }, 9),
  say(
    '`SplitFormBlock` uses `Fields()` from `ElementForm`. The userforms subtree — `EditableFormField` with its own options, plus `EmailRecipient` — is in scope; `SubmittedForm` records stay out.\n\nA trap worth naming: `EditableFormField` uses a polymorphic `ParentClass`, and this project already carries a bug workaround for it.',
    10,
  ),
  {
    id: id(),
    ts: at(10),
    type: 'shell',
    command: 'git status --short',
    output: ' M app/src/Page.php',
    status: 'done',
  },
  say('Thanks — that confirms the working tree is clean apart from the page.', 11, 'user'),
  ran('Write', { file_path: 'docs/plan.md', content: '# Plan' }, 11),
  ran(
    'Bash',
    { description: 'Run the test suite', command: 'vendor/bin/phpunit' },
    11,
    'OK (42 tests)',
  ),
  say('Tests pass. The importer must set `ParentClass` explicitly for `SplitFormBlock`.', 12),
];

/** A long unbroken run: the case that used to read as ruled paper. */
export const ledgerRun: TranscriptItem[] = [
  say('Sweeping the codebase for every call site.', 20),
  ...['Grep', 'Read', 'Read', 'Bash', 'Read', 'Grep', 'Bash'].map((tool, i) =>
    ran(tool, { description: `step ${i + 1}`, file_path: `src/module/file${i + 1}.ts` }, 20),
  ),
  say('Seven sites, all in one module. That makes this a single change rather than a sweep.', 21),
];

const reached = (name: string, minute: number, delta: number, cost: number, recognised = true) =>
  ({
    id: id(),
    ts: at(minute),
    type: 'milestone',
    name,
    recognised,
    deltaTokens: delta,
    costDelta: cost,
  }) satisfies TranscriptItem;

/**
 * Two stages closing, with work either side of each.
 *
 * The bar's whole job is to read as a boundary the eye crosses rather than an
 * alert, and that only shows with prose and machinery around it. The second
 * name is one the flow does not declare, so the story holds both registers:
 * the lit rule and the flagged one.
 */
export const milestoneRun: TranscriptItem[] = [
  say('The plan is agreed: the reader moves to the model layer, tests first.', 12),
  reached('planned', 13, 12_400, 0.31),
  say('Writing the failing test for the stale-HEAD branch before I touch the reader.', 14),
  ran('Bash', { description: 'Run the new test', command: 'uv run pytest -k stale_head' }, 15),
  ran('Edit', { file_path: 'src/maelstrom/task_index.py' }, 16),
  say('Green. The reader now restamps only when the scan completed.', 18),
  reached('built', 19, 95_000, 2.1),
  say('Handing off to the deploy step, which the flow does not name.', 21),
  reached('deployed', 22, 8_300, 0.14, false),
];

/**
 * Quiet self-talk against the reading rank: the case the two ranks of prose are built for.
 * Long enough to read start to finish, because a one-line message does not
 * show whether 13px muted holds up.
 */
export const quietTranscript: TranscriptItem[] = [
  say('Checking whether the allocator can take another base before I start the service.', 30),
  ran(
    'Bash',
    { description: 'List the bases in use', command: 'mael env list --ports' },
    30,
    'alpha 342  bravo 517',
  ),
  say(
    'Free port 342 before you retry, or the allocator moves every port in this worktree.\n\n<user-attention low>\nThe allocator refuses a base already in use, and 342 is held by `alpha`. I can either free it or let the allocator pick the next one, which would move every service port in this worktree.\n\nI will wait for you rather than renumbering ports underneath a running service.',
    31,
  ),
  say('Free it — nothing is attached to alpha any more.', 31, 'user'),
];

/** A settled question, a stale one and a real user turn, so the two washes compare directly. */
export const settledQuestions: TranscriptItem[] = [
  say('Free port 342 before you retry, or the allocator moves every port in this worktree.', 40),
  {
    id: id(),
    ts: at(40),
    type: 'question',
    requestId: `req-${n}`,
    questions: [
      {
        question: 'Free the port or let the allocator move it?',
        header: 'Port',
        multiSelect: false,
        options: [],
      },
    ],
    answers: { 'Free the port or let the allocator move it?': 'Free it' },
  },
  say('Free it — nothing is attached to alpha any more.', 41, 'user'),
  {
    id: id(),
    ts: at(42),
    type: 'question',
    requestId: `req-${n}`,
    questions: [
      {
        question: 'Rebase now, or wait for CI?',
        header: 'Rebase',
        multiSelect: false,
        options: [],
      },
    ],
    stale: true,
  },
];

/** A question that waits for its reply, with two steps so that Next and Back both draw. */
export const openQuestion: TranscriptItem[] = [
  say('Two choices settle the layout before the build starts.', 45),
  {
    id: id(),
    ts: at(45),
    type: 'question',
    requestId: `req-${n}`,
    questions: [
      {
        question: 'Where do the empty worktree boxes go?',
        header: 'Empty boxes',
        multiSelect: false,
        options: [
          { label: 'Compact strip', description: 'Below the last row of the lane.' },
          { label: 'One cell each', description: 'Each empty box is the size of one node.' },
        ],
      },
      {
        question: 'Which order do the boxes take?',
        header: 'Box order',
        multiSelect: false,
        options: [{ label: 'By name', description: 'Alpha first.' }],
      },
    ],
  },
];

/** A quiet block short enough that the clamp offers no control. */
export const quietShort: TranscriptItem[] = [
  say('<user-attention low>\nOne short line of working detail.', 50),
];

/**
 * A quiet block for each markdown element it might open with — the
 * highest-risk case for the clamp: `max-height` cannot know where a block
 * boundary falls, so a heading, a list, a fence or a table at the top can cut
 * mid-row in a way a plain paragraph does not.
 */
export const quietBlockElements: TranscriptItem[] = [
  say(
    '<user-attention low>\n## A heading first\n\nThen prose long enough to run past the clamp and show whether the fade lands cleanly below a fixed 24px heading.',
    60,
  ),
  say(
    '<user-attention low>\n- First item in a list that opens the block\n- Second item\n- Third item, long enough to wrap onto a second line and test the clamp against list rhythm rather than paragraph rhythm',
    61,
  ),
  say(
    '<user-attention low>\n```ts\nfunction opensWithAFence() {\n  return "chrome alone is about one line";\n}\n```\n\nProse after the fence, to check the clamp still finds it.',
    62,
  ),
  say(
    '<user-attention low>\n| Token | Value |\n| --- | --- |\n| `--text-ui` | 13px |\n| `--fg-recessed` | tracks `--fg-faint` |\n\nProse after the table.',
    63,
  ),
];

/** Every markdown element the agent actually emits, at panel width. */
export const markdownSample = `# A plan document

Prose sits at the reading size, and the measure caps it so a wide panel does not
produce a line the eye cannot track back from.

## What is wrong

1. **Prose and machinery sat at the same rank.** One size step apart, both boxed.
2. **The ramp had four steps for six roles**, so components invented their own.

### src/maelstrom/cli.py

A heading naming a file must keep its case, which is why headings are not
transformed. Inline literals like \`--measure-prose\` sit inside prose.

- A list item, indented proportionately to the body size.
- A second, to show the rhythm between them.

\`\`\`css
.markdown {
  font-size: var(--text-md);
}
\`\`\`

<user-attention low>
Working detail reads at the smaller rank. It holds \`--text-ui\` and a
[link](/docs) like any other prose.

> A quote, for the rail it draws.

| Token | Value |
| --- | --- |
| \`--text-md\` | 16px |
| \`--measure-prose\` | 80ch |
`;

/**
 * A picture the stories can fetch without a server: a grey PNG as a data URL.
 * Its hash is not the one the first read carries, so that read shows the
 * changed note.
 */
const SHOT =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAKAAAABaCAIAAACwpMoFAAAAnUlEQVR42u3RAQEAAAjCMPpnIxQ9dI/wpTpdLAAswAIswAIswAIMWIAFWIAFWIAFGLAAC7AAC7AAC7AAAxZgARZgARZgAQYswAIswAIswAIMWIAFWIAFWIAFWIABC7AAC7AAC7AAAxZgARZgARZgAQYswAIswAIswAIswIAFWIAFWIAFWIABC7AAC7AAC7AACzBgARZgARZgARbgXw2nq4DbEUESMgAAAABJRU5ErkJggg==';

/** Image reads: a file changed since the read, and one outside the worktree. */
export const imageReads: TranscriptItem[] = [
  {
    ...ran('Read', { file_path: 'test-results/login/shot.png' }, 12, ''),
    image: { url: SHOT, sha256: 'not-the-hash-of-shot' },
  },
  {
    ...ran('Read', { file_path: '/tmp/screenshot.png' }, 13, ''),
    image: { url: null, sha256: null },
  },
];
