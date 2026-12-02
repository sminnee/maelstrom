// The content of the desktop views mockup: the tasks that are off the desk, one task, one plan,
// one changeset and the facts of the About box.
//
// The tasks, the plan text, the commits, the file names and the versions are a copy of the live
// state of 2026-12-02. The comments, the hunks, the pin and the machine readings are written for the mockup.

/** Tasks that are not on the desk: [project, id, title, status, branch]. */
export const offDesk = [
  [
    'maelstrom',
    'dep9.1',
    'Redesign 1b: apply the brand foundations and the shell',
    'todo',
    'feat/brand-foundations',
  ],
  [
    'maelstrom',
    '3x7a',
    'Redesign 2: the canvas as lanes and nodes',
    'todo',
    'feat/transit-map-visuals',
  ],
  [
    'maelstrom',
    '4abk',
    'Redesign 3: decisions, the panel and reading',
    'todo',
    'feat/brand-reading',
  ],
  [
    'maelstrom',
    'fky9',
    'Redesign 4: the task list, forms and the narrow layout',
    'todo',
    'feat/brand-task-list',
  ],
  [
    'askastro',
    'uuev.2',
    'Make Tool generic in its args type, so overrides keep the contract',
    'todo',
    'chore/astral-ty-replacement',
  ],
  [
    'askastro',
    'uuev.3',
    'Clear the remaining ty diagnostics that are cheap to fix',
    'todo',
    'chore/astral-ty-replacement',
  ],
  ['askastro', 'hyuq.1.2', 'Stub integration: Slack', 'todo', 'feat/stub-slack'],
  ['askastro', 'hyuq.1.3', 'Stub integration: Figured', 'todo', 'feat/stub-figured'],
  ['askastro', 'hyuq.1.8', 'Stub integration: Trello', 'todo', 'feat/stub-trello'],
  [
    'askastro',
    'hyuq.2',
    'Decline or block a requested integration, with a message to the requesters',
    'todo',
    'feat/decline-integration',
  ],
];

/** The count of tasks that are open: todo, in progress or built, in all projects. */
export const OPEN_TASKS = 430;

/** The task that the task list has open. */
export const openTask = {
  id: '3x7a',
  project: 'maelstrom',
  title: 'Redesign 2: the canvas as lanes and nodes',
  status: 'Todo',
  fields: [
    ['Branch', 'feat/transit-map-visuals', 'branch'],
    ['Follows', 'dep9.1', 'id'],
    ['Mode', 'Plan'],
    ['Priority', 'Medium'],
    ['Created', '2 Dec, 09:18'],
  ],
  content: [
    ['h', 'Goal'],
    [
      'p',
      'The canvas reads as a transit map. Each project is a lane with one line colour, and the shape of each node says its state.',
    ],
    ['h', 'In scope'],
    [
      'ul',
      [
        'The lane line, the task node in each state, the phase label, the worktree box, the expanded node, the attention item in Seal, and the agent-at-work signal.',
        'The retirement of the hue for each phase, and of each rule that assumed it.',
      ],
    ],
    ['h', 'Out of scope'],
    ['p', 'The decision block inside the expanded node (Redesign 3).'],
    ['h', 'Pointers'],
    [
      'p',
      '`docs/design/brand-guide.md` sections "Canvas" and "Colour", `orchestrator-ui/src/canvas/`, `orchestrator-ui/src/protocol/phase.ts`.',
    ],
  ],
};

/** The plan in the document view. A `mark` names the span that a comment is on. */
export const plan = {
  title: 'A desk mockup in the brand: graph, kanban and session',
  kind: 'Plan',
  task: 'zcxi',
  version: 3,
  versions: [
    'v3 · awaiting review · 2 Dec',
    'v2 · changes requested · 2 Dec',
    'v1 · changes requested · 1 Dec',
  ],
  status: 'Awaiting review',
  /** What the user wrote in the review dock, in the second state of the view. */
  feedback:
    'Great progress!\n\nThe status chips of the task list are too many. Show Open and All as one switch, and keep the filter for a more specific choice.\n\nThe icons of the task list are good, but the checkbox is extra space. Turn the icon into a checkbox on focus.\n\nThe list by zone is very useful on a phone. Keep it, and add the list with a line as a second option.',
  read: '9 min read',
  blocks: [
    ['h2', 'Executive summary'],
    ['h3', 'Now'],
    [
      'ul',
      [
        'The brand guide and its live reference show each rule on a small sample: two lanes and six nodes. No page shows the brand on a full app view.',
        "Today's desk is crowded: 7 projects, about 60 worktrees, 9 tasks that await a merge, 2 unanswered agents and 1 attention item.",
        'The brand guide has no shape for some states the real desk has: done, stopped, unanswered, a PR conflict, a free agent, a worktree on a remote host.',
      ],
    ],
    ['h3', "When we're done"],
    [
      'ul',
      [
        'One static page shows the core view in the brand: the desk on the left, a session on the right.',
        "The data is a copy of today's real desk, with real project names, task titles, branches and PR numbers.",
        '{The light scheme is tuned first.} The dark scheme works and is checked, with less tuning.',
        'The page states each choice it makes that the brand guide does not cover, so you can accept or refuse each one.',
      ],
    ],
    [
      'p',
      'The approach: write one data file from the live desk, draw it with a small script and the brand tokens, and check each drawing with screenshots until no label overlaps and the page reads as the brand.',
    ],
    ['h2', 'Key decisions'],
    [
      'table',
      ['Decision', 'Reason'],
      [
        ['Real names in the data file', 'A crowded desk is the test. Invented data is too tidy.'],
        [
          'A script draws the views from one data file',
          'A change to the data redraws each view. The layout rules become a reference for the build.',
        ],
        [
          'The kanban uses the signs of the graph',
          'The two views read as two drawings of one thing.',
        ],
        [
          'The session stops for your review before a PR',
          'The look is a matter of taste. A PR for each round is noise.',
        ],
      ],
    ],
    ['quote', 'Character comes from six named moves, not from more decoration.'],
    ['h2', 'Contract changes'],
    [
      'p',
      'None. The mockup is a design page. It is not app code, it uses no app component, and no test reads it.',
    ],
    [
      'code',
      'orchestrator-ui/brand/mockups/',
      [
        'desk.html      the page',
        'desk.css       the styles, from ../tokens.css',
        'desk.js        draws the graph and the kanban',
        'desk-data.js   the desk of 2026-12-02',
      ],
    ],
    ['h2', 'Risks'],
    [
      'ul',
      [
        'A crowded lane can make labels overlap. The page counts each overlap, and the count must be 0.',
        'Customer names go into the repository. You accepted this.',
      ],
    ],
  ],
  outline: [
    ['Executive summary', 0, true],
    ['Now', 1],
    ["When we're done", 1],
    ['Key decisions', 0],
    ['Contract changes', 0],
    ['Risks', 0],
    ['Referenced by', 0],
  ],
  comments: [
    {
      on: 'The light scheme is tuned first.',
      text: 'Check the dark scheme at each round too. I use it at night.',
      by: 'You · v3 · 14:36',
    },
    {
      on: 'The session stops for your review before a PR',
      text: 'Good. Present a verification document each round.',
      by: 'You · v2 · resolved',
      resolved: true,
    },
  ],
  referencedBy: [
    ['3x7a', 'Redesign 2: the canvas as lanes and nodes'],
    ['fky9', 'Redesign 4: the task list, forms and the narrow layout'],
  ],
};

/** The changeset in the Changes view: the branch of task zcxi against main. */
export const changes = {
  branch: 'feat/maelstrom-desk-mockup',
  commits: [
    ['d1649288', 'The mockup graph packs each zone, with worktree boxes and comms'],
    ['927e6028', 'The mockup has one graph, with a row for each chain'],
    ['66191ffb', 'The brand guide names the mockups directory'],
    ['8ee6a5ff', 'A mockup draws the desk three ways beside a session'],
    ['2bb8ec4b', 'The desk of 2026-12-02 is one data file for the mockup'],
  ],
  stats: [7, 3284, 3],
  groups: [
    {
      name: 'Mockups',
      files: [
        ['A', 'orchestrator-ui/brand/mockups/desk.js', 636, 0],
        ['A', 'orchestrator-ui/brand/mockups/desk.css', 1374, 0],
        ['A', 'orchestrator-ui/brand/mockups/desk-data.js', 1017, 0],
        ['A', 'orchestrator-ui/brand/mockups/desk.html', 244, 0],
      ],
    },
    {
      name: 'Brand',
      files: [
        ['M', 'orchestrator-ui/brand/tokens.css', 1, 1],
        ['M', 'docs/design/brand-guide.md', 5, 2],
      ],
    },
    { name: 'Config', files: [['M', 'orchestrator-ui/knip.json', 7, 0]] },
  ],
  /** The file cards that the view shows. A row is [kind, old line, new line, text]. */
  cards: [
    {
      status: 'M',
      path: 'orchestrator-ui/brand/tokens.css',
      added: 1,
      removed: 1,
      rows: [
        ['gap', '3 lines'],
        ['hunk', '@@ -4,7 +4,7 @@'],
        [
          '',
          4,
          4,
          ' * Only the live reference (index.html) and the mockups read this file. The app reads',
        ],
        [
          '',
          5,
          5,
          ' * src/styles/tokens.css until the redesign replaces that file with these values.',
        ],
        ['', 6, 6, ' *'],
        ['d', 7, '', ' * Light is the default scheme, and the dark scheme follows the system.'],
        [
          'a',
          '',
          7,
          ' * Light is the default scheme, and the dark scheme follows the operating system.',
        ],
        [
          '',
          8,
          8,
          ' * Each colour is `light-dark(light, dark)`, so `color-scheme` alone selects the',
        ],
        ['gap', 'to end of file'],
      ],
    },
    {
      status: 'A',
      path: 'orchestrator-ui/brand/mockups/desk.js',
      added: 636,
      removed: 0,
      rows: [
        ['gap', '206 lines'],
        [
          'hunk',
          '@@ -0,0 +207,22 @@ The graph: one line for each project, packed in rows in each zone',
        ],
        ['a', '', 207, '<k>const</k> G = {'],
        ['a', '', 208, '  col: <n>160</n>,'],
        ['a', '', 209, '  quietRow: <n>120</n>,'],
        ['a', '', 210, '  liveRow: <n>160</n>,'],
        [
          'a',
          '',
          211,
          '  cols: { queued: <n>3</n>, next: <n>2</n>, running: <n>2</n>, built: <n>2</n>, done: <n>2</n> },',
          'comment',
        ],
        ['a', '', 212, '};'],
        ['a', '', 213, ''],
        ['a', '', 214, '<k>function</k> drawGraph(model) {'],
        ['a', '', 215, '  <k>const</k> at = {};'],
        ['a', '', 216, '  <k>let</k> x = <n>40</n>;'],
        ['a', '', 217, '  <k>for</k> (<k>const</k> zone <k>of</k> zones) {'],
        ['a', '', 218, '    <k>const</k> cols = G.cols[zone.id];'],
        ['a', '', 219, '    <k>const</k> width = cols * G.col + <n>100</n>;'],
        ['a', '', 220, '    <k>const</k> first = x + <n>40</n>;'],
        [
          'a',
          '',
          221,
          '    at[zone.id] = { x, cols, width, first, turn: first + (cols - <n>1</n>) * G.col + <n>152</n> };',
        ],
        ['a', '', 222, '    x += width;'],
        ['a', '', 223, '  }'],
        ['gap', 'to end of file'],
      ],
      comment: {
        on: 'line 211',
        text: 'Three columns in Queued is tight for askastro. Try four.',
      },
    },
    {
      status: 'M',
      path: 'orchestrator-ui/src/canvas/layout.ts',
      pinned: true,
      rows: [
        ['hunk', 'Lines 41 to 46, pinned from "Uses of ZONE_WIDTH"'],
        ['', 41, 41, '<c>/** The width of a zone on the canvas, in px. */</c>'],
        ['', 42, 42, '<k>export const</k> ZONE_WIDTH = <n>420</n>;'],
        ['', 43, 43, ''],
        ['', 44, 44, '<k>export function</k> zoneLeft(index: <k>number</k>): <k>number</k> {'],
        ['', 45, 45, '  <k>return</k> index * ZONE_WIDTH;'],
        ['', 46, 46, '}'],
      ],
    },
  ],
};

/** The facts of the About box. */
export const about = {
  version: '0.2.0',
  release: 'main-77ddb00a458a',
  channel: 'main',
  update: 'Updated to main-77ddb00a458a · 1 Dec, 22:50',
  parts: [
    ['cli', '039f471e99'],
    ['orchestrator', 'ddf085db57'],
    ['agent-daemon', '6f520fb1eb'],
    ['web', '1c99812e84'],
    ['domain', '0b92b2b86a'],
  ],
  facts: [
    ['Projects', '~/projects', 'mono'],
    ['Config', '~/.maelstrom/config.yaml', 'mono'],
    ['Practices', 'minnstack'],
    ['Agent host', 'Reachable'],
    ['Passkey', 'monolith · Chrome'],
  ],
  hosts: [
    {
      name: 'monolith',
      role: 'This server',
      state: 'cmux · SSH',
      version: 'main-77ddb00a458a',
      load: [22, 30, 26, 41, 38, 52, 47, 35, 44, 61, 58, 49],
    },
    {
      name: 'cobalt',
      role: 'Remote host',
      state: 'Online since 08:12',
      version: 'main-77ddb00a458a',
      load: [8, 6, 12, 9, 14, 30, 42, 37, 20, 12, 9, 11],
    },
  ],
};
