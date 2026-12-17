import { deskIdForTask } from '../protocol/deskId';
import type { Agent, Task, Worktree } from '../protocol/entities';
import type { AgentId } from '../protocol/ids';
import { isActionable } from '../protocol/phase';
import type { Transcript } from '../protocol/transcript';
import { makeAgent, makeAttention, makeProject, makeWorktree, worldWith } from './fixtures';
import { task, type Seed } from './seedWorld';

/** The task whose agent asks a permission: `site-decision` opens its card. */
export const SITE_ASK_TASK = 'RB-8';

const PROJECTS = ['northwind', 'riverbend', 'fernhill'];

/**
 * A desk for the public site's captures: three made-up projects, a chain of four tasks on
 * one Follows row, nodes that work, wait on the user, are built and are done, and one
 * permission prompt. It names no real project. The agents and transcripts are dated from the
 * page load, so each age reads as minutes, not months: the app reads the real clock.
 */
export function siteDesk(): Seed {
  const now = Date.now();
  const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();

  const tasks: Task[] = [
    // northwind: the chain. Plan, build, document, watch the PR: one branch, one PR.
    task({
      id: 'NW-30',
      project: 'northwind',
      title: 'Plan the CSV export of reports',
      status: 'merged',
      command: 'plan-next-step',
      branch: 'feat/report-export',
      parent: 'NW-29',
    }),
    task({
      id: 'NW-31',
      project: 'northwind',
      title: 'Add CSV export to reports',
      status: 'in-progress',
      branch: 'feat/report-export',
      parent: 'NW-29',
      follows: ['NW-30'],
    }),
    task({
      id: 'NW-32',
      project: 'northwind',
      title: 'Document the report export',
      status: 'todo',
      branch: 'feat/report-export',
      parent: 'NW-29',
      follows: ['NW-31'],
    }),
    task({
      id: 'NW-33',
      project: 'northwind',
      title: 'Watch the report export PR',
      status: 'todo',
      command: 'watch-pr',
      branch: 'feat/report-export',
      parent: 'NW-29',
      follows: ['NW-32'],
    }),
    // riverbend: the ask, a built PR, a done fix and the next task.
    task({
      id: SITE_ASK_TASK,
      project: 'riverbend',
      title: 'Rate-limit the login endpoint',
      status: 'in-progress',
      branch: 'feat/login-rate-limit',
    }),
    task({
      id: 'RB-6',
      project: 'riverbend',
      title: 'Upgrade to Node 24',
      status: 'built',
      branch: 'chore/node-24',
      prNumber: 87,
    }),
    task({
      id: 'RB-4',
      project: 'riverbend',
      title: 'Fix the flaky signup test',
      status: 'merged',
      branch: 'fix/signup-flake',
    }),
    task({
      id: 'RB-9',
      project: 'riverbend',
      title: 'Add an audit log for admin actions',
      status: 'todo',
      branch: 'feat/admin-audit-log',
    }),
    // fernhill: a question, and a queued follower.
    task({
      id: 'FH-14',
      project: 'fernhill',
      title: 'Plan the search page',
      status: 'in-progress',
      command: 'plan-next-step',
      branch: 'feat/search',
    }),
    task({
      id: 'FH-15',
      project: 'fernhill',
      title: 'Build the search page',
      status: 'todo',
      branch: 'feat/search',
      follows: ['FH-14'],
    }),
  ];
  const byId = Object.fromEntries(tasks.map((t) => [t.id, t]));
  for (const t of tasks) t.actionable = isActionable(t, byId);

  const worktrees: Worktree[] = [
    makeWorktree({
      id: 'northwind-alpha',
      project: 'northwind',
      nato: 'alpha',
      path: '/home/dev/projects/northwind/northwind-alpha',
      branch: 'feat/report-export',
      dirtyFiles: 4,
      localCommits: 2,
    }),
    makeWorktree({
      id: 'riverbend-alpha',
      project: 'riverbend',
      nato: 'alpha',
      path: '/home/dev/projects/riverbend/riverbend-alpha',
      branch: 'feat/login-rate-limit',
      dirtyFiles: 2,
    }),
    makeWorktree({
      id: 'riverbend-bravo',
      project: 'riverbend',
      nato: 'bravo',
      path: '/home/dev/projects/riverbend/riverbend-bravo',
      branch: 'chore/node-24',
      prNumber: 87,
      prUrl: 'https://github.com/acme/riverbend/pull/87',
      prState: 'ready',
    }),
    makeWorktree({
      id: 'fernhill-alpha',
      project: 'fernhill',
      nato: 'alpha',
      path: '/home/dev/projects/fernhill/fernhill-alpha',
      branch: 'feat/search',
    }),
  ];

  const run = (id: string, taskId: string, worktreeId: string, over: Partial<Agent>): Agent => {
    const t = byId[taskId]!;
    return makeAgent({
      id,
      session: `sess-${id}`,
      cwd: worktrees.find((w) => w.id === worktreeId)!.path,
      taskId,
      project: t.project,
      worktreeId,
      startedAt: ago(50),
      ...over,
    });
  };
  const agents: Agent[] = [
    run('a41c07e2', 'NW-31', 'northwind-alpha', {
      state: 'processing',
      lastMessage: 'Streaming the rows, so a large report stays out of memory.',
      lastMessageAt: ago(1),
    }),
    run('c63e29a4', SITE_ASK_TASK, 'riverbend-alpha', {
      state: 'awaiting-permission',
      waitingOn: 'Bash: npm install express-rate-limit',
      lastMessage: 'The limiter needs one package. I ask before I install it.',
      lastMessageAt: ago(3),
      pendingRequestIds: ['req-rb8-perm'],
    }),
    run('e85a4bc6', 'FH-14', 'fernhill-alpha', {
      state: 'awaiting-question',
      waitingOn: 'Search as you type, or on Enter?',
      lastMessage: 'Two behaviours fit the brief. I need a steer.',
      lastMessageAt: ago(6),
      pendingRequestIds: ['req-fh14-q'],
    }),
  ];

  const attention = [
    makeAttention({
      id: 'att-rb8-perm',
      kind: 'permission',
      agentId: 'c63e29a4',
      taskId: SITE_ASK_TASK,
      requestId: 'req-rb8-perm',
      summary: 'Bash: npm install express-rate-limit',
      raisedAt: ago(3),
    }),
    makeAttention({
      id: 'att-fh14-q',
      kind: 'question',
      agentId: 'e85a4bc6',
      taskId: 'FH-14',
      requestId: 'req-fh14-q',
      summary: 'Search as you type, or on Enter?',
      raisedAt: ago(6),
    }),
  ];

  const transcripts: Record<AgentId, Transcript> = {
    c63e29a4: {
      agentId: 'c63e29a4',
      truncatedBefore: false,
      items: [
        {
          id: 'c63e29a4-m1',
          ts: ago(4),
          type: 'message',
          role: 'assistant',
          markdown: 'The limiter needs one package. I ask before I install it.',
        },
        {
          id: 'c63e29a4-perm',
          ts: ago(3),
          type: 'permission_request',
          requestId: 'req-rb8-perm',
          tool: 'Bash',
          input: { command: 'npm install express-rate-limit' },
          description: 'Add the rate-limit package',
          remember: 'Always allow Bash(npm install:*)',
        },
      ],
    },
    e85a4bc6: {
      agentId: 'e85a4bc6',
      truncatedBefore: false,
      items: [
        {
          id: 'e85a4bc6-q',
          ts: ago(6),
          type: 'question',
          requestId: 'req-fh14-q',
          questions: [
            {
              question: 'Search as you type, or on Enter?',
              header: 'Search',
              multiSelect: false,
              options: [
                { label: 'As you type', description: 'Results after a 200 ms pause.' },
                { label: 'On Enter', description: 'One request for each search.' },
              ],
            },
          ],
        },
      ],
    },
  };

  const world = worldWith({
    projects: PROJECTS.map((id) => makeProject({ id, name: id })),
    worktrees,
    tasks,
    agents,
    attention,
    desk: tasks.map((t) => ({ id: deskIdForTask(t.id), addedAt: ago(120) })),
  });
  world.host = {
    ...world.host!,
    name: 'devbox',
    since: ago(600),
    usage: {
      fiveHour: { utilization: 0.34, resetsAt: Math.round(now / 1000 + 3 * 3600) },
      sevenDay: { utilization: 0.41, resetsAt: Math.round(now / 1000 + 4 * 24 * 3600) },
      at: new Date(now).toISOString(),
    },
  };
  return { world, transcripts };
}
