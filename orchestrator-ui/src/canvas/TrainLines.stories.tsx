import type { Story } from '@ladle/react';
import { useState } from 'react';
import { createMemoryRouter } from 'react-router';
import { FakeApp } from '../fake/FakeApp';
import { makeAgent, makeTask, onDesk } from '../fake/fixtures';
import type { Seed } from '../fake/seedWorld';
import { routes } from '../nav/routes';
import type { Agent, Task } from '../protocol/entities';

export default { title: 'Canvas / Train lines' };

type Stage = 'queued' | 'next' | 'running' | 'built';

/** One task of a fixture graph: its project, its stage and the ids it follows. */
function t(id: string, project: string, stage: Stage, follows: string[] = [], title = id): Task {
  return makeTask({
    id,
    notebookId: id,
    project,
    title,
    branch: `feat/${id.toLowerCase()}`,
    status: stage === 'running' ? 'in-progress' : stage === 'built' ? 'built' : 'todo',
    actionable: stage === 'next',
    follows,
  });
}

/** An agent that works on each running task. */
const agentsOf = (tasks: Task[]): Agent[] =>
  tasks
    .filter((task) => task.status === 'in-progress')
    .map((task) =>
      makeAgent({
        id: `agent-${task.id}`,
        taskId: task.id,
        state: 'processing',
        project: task.project,
      }),
    );

/** The seed, with only `tasks` on the desk: no worktree but `_main`, no agent but theirs. */
function onlyThese(tasks: Task[]) {
  return (seed: Seed) => {
    const { world } = seed;
    world.tasks = Object.fromEntries(tasks.map((task) => [task.id, task]));
    world.desk = Object.fromEntries(onDesk(tasks).map((entry) => [entry.id, entry]));
    world.agents = Object.fromEntries(agentsOf(tasks).map((agent) => [agent.id, agent]));
    world.attention = {};
    world.comms = {};
    world.worktrees = Object.fromEntries(
      Object.entries(world.worktrees).filter(([, w]) => w.nato === '_main'),
    );
    seed.transcripts = {};
  };
}

function Harness({ tasks }: { tasks: Task[] }) {
  // A memory router: Ladle owns the page's URL.
  const [router] = useState(() => createMemoryRouter(routes, { initialEntries: ['/desk/graph'] }));
  return (
    <div style={{ height: '100vh' }}>
      <FakeApp amend={onlyThese(tasks)} router={router} />
    </div>
  );
}

const CHAIN = [
  t('MAEL-1', 'maelstrom', 'built', [], 'Store the follows links'),
  t('MAEL-2', 'maelstrom', 'running', ['MAEL-1'], 'Split the graph into lines'),
  t('MAEL-3', 'maelstrom', 'next', ['MAEL-2'], 'Draw a line by segment'),
  t('MAEL-4', 'maelstrom', 'queued', ['MAEL-3'], 'Name a foreign stop'),
  t('MAEL-5', 'maelstrom', 'queued', ['MAEL-4'], 'Zoom on the wheel'),
];

const BRANCH = [
  t('NORT-1', 'northwind', 'next', [], 'Order export'),
  t('NORT-2', 'northwind', 'queued', ['NORT-1'], 'CSV columns'),
  t('NORT-3', 'northwind', 'queued', ['NORT-2'], 'Export schedule'),
  t('NORT-4', 'northwind', 'queued', ['NORT-1'], 'Export audit log'),
];

const ACROSS = [
  t('MAEL-10', 'maelstrom', 'built', [], 'Remote host API'),
  t('NORT-10', 'northwind', 'next', ['MAEL-10'], 'Use the remote host API'),
  t('NORT-11', 'northwind', 'queued', ['NORT-10'], 'Remote host settings'),
  t('MAEL-11', 'maelstrom', 'queued', ['NORT-11'], 'Remote host docs'),
];

const LOOSE = Array.from({ length: 7 }, (_, i) =>
  t(`RIVR-${i + 1}`, 'riverbend', i < 2 ? 'next' : 'queued', [], `Loose task ${i + 1}`),
);

/** What to look at: one line, left to right from queued to built, with no trunk. */
export const OneChain: Story = () => <Harness tasks={CHAIN} />;

/** What to look at: a second follower on a row below, joined by a 45° branch. */
export const Branch: Story = () => <Harness tasks={BRANCH} />;

/**
 * What to look at: one line in the maelstrom lane holds the tasks of two
 * projects. Each segment has the colour of the task at its left end, and each
 * northwind stop names its project.
 */
export const CrossProject: Story = () => <Harness tasks={ACROSS} />;

/** What to look at: a lane of only loose tasks: the trunk with its Loose rows. */
export const LooseOnly: Story = () => <Harness tasks={LOOSE} />;

/** What to look at: several lines and a trunk in each lane, most advanced line first. */
export const ManyTasks: Story = () => (
  <Harness
    tasks={[
      ...CHAIN,
      ...BRANCH,
      ...ACROSS,
      ...LOOSE,
      t('MAEL-20', 'maelstrom', 'queued', [], 'Loose in maelstrom'),
      t('MAEL-21', 'maelstrom', 'next', [], 'Another loose task'),
      t('NORT-20', 'northwind', 'queued', [], 'Loose in northwind'),
      t('RIVR-20', 'riverbend', 'queued', [], 'Short line, head'),
      t('RIVR-21', 'riverbend', 'queued', ['RIVR-20'], 'Short line, tail'),
    ]}
  />
);
