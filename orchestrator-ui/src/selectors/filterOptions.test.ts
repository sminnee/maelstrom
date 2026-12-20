import { describe, expect, it } from 'vitest';
import { filterOptions } from './filterOptions';
import { noFilters, type Filters } from './filters';
import {
  makeAgent,
  makeDeskEntry,
  makeProject,
  makeTask,
  makeWorktree,
  worldWith,
} from '../fake/fixtures';
import { deskIdForAgent, deskIdForTask } from '../protocol/deskId';

describe('filterOptions', () => {
  const world = worldWith({
    // riverbend has no task, so the list offers no riverbend.
    projects: [
      makeProject({ id: 'northwind' }),
      makeProject({ id: 'maelstrom' }),
      makeProject({ id: 'riverbend' }),
    ],
    tasks: [
      makeTask({ id: 'T1', project: 'northwind', branch: 'feat/orders' }),
      makeTask({ id: 'T2', project: 'northwind', branch: 'feat/db' }),
      makeTask({ id: 'T3', project: 'maelstrom', branch: 'feat/ui' }),
    ],
  });

  /** T1 is on the desk; T3, in another project, is not and has no agent. */
  const desk = worldWith({
    projects: [makeProject({ id: 'northwind' }), makeProject({ id: 'maelstrom' })],
    tasks: [
      makeTask({ id: 'T1', project: 'northwind', branch: 'feat/orders' }),
      makeTask({ id: 'T3', project: 'maelstrom', branch: 'feat/ui' }),
    ],
    desk: [makeDeskEntry({ id: deskIdForTask('T1') })],
  });

  it('lists the projects of every task, and every branch keyed by its project so shared names stay apart', () => {
    const shared = worldWith({
      tasks: [
        makeTask({ id: 'T1', project: 'northwind', branch: 'main' }),
        makeTask({ id: 'T2', project: 'maelstrom', branch: 'main' }),
      ],
    });
    expect(filterOptions(shared, noFilters(), ['list']).branches).toEqual([
      { key: 'maelstrom/main', label: 'maelstrom/main' },
      { key: 'northwind/main', label: 'northwind/main' },
    ]);
    expect(filterOptions(world, noFilters(), ['list']).projects).toEqual([
      'maelstrom',
      'northwind',
    ]);
  });

  it('narrows the branches to the chosen project and drops the project from the label', () => {
    expect(
      filterOptions(world, { ...noFilters(), projects: ['maelstrom'] }, ['list']).branches,
    ).toEqual([{ key: 'maelstrom/feat/ui', label: 'feat/ui' }]);
    // A pick of several keeps each picked project's branches, named with their project.
    const three = worldWith({
      tasks: [
        makeTask({ id: 'T1', project: 'northwind', branch: 'feat/orders' }),
        makeTask({ id: 'T3', project: 'maelstrom', branch: 'feat/ui' }),
        makeTask({ id: 'T4', project: 'riverbend', branch: 'feat/map' }),
      ],
    });
    expect(
      filterOptions(three, { ...noFilters(), projects: ['maelstrom', 'riverbend'] }, ['list'])
        .branches,
    ).toEqual([
      { key: 'maelstrom/feat/ui', label: 'maelstrom/feat/ui' },
      { key: 'riverbend/feat/map', label: 'riverbend/feat/map' },
    ]);
  });

  it('offers only the desk work on the canvas', () => {
    expect(filterOptions(desk, noFilters(), ['desk'])).toEqual({
      projects: ['northwind'],
      branches: [{ key: 'northwind/feat/orders', label: 'northwind/feat/orders' }],
    });
  });

  it('offers the Desk options on Needs you, which lists the desk work', () => {
    expect(filterOptions(desk, noFilters(), ['needs'])).toEqual({
      projects: ['northwind'],
      branches: [{ key: 'northwind/feat/orders', label: 'northwind/feat/orders' }],
    });
  });

  it("offers a free agent's worktree branch on the canvas", () => {
    const free = worldWith({
      worktrees: [makeWorktree({ id: 'riverbend-alpha', project: 'riverbend', branch: 'fix/map' })],
      agents: [makeAgent({ id: 'free-1', taskId: '', project: '', worktreeId: 'riverbend-alpha' })],
      desk: [makeDeskEntry({ id: deskIdForAgent('free-1') })],
    });
    expect(filterOptions(free, noFilters(), ['desk'])).toEqual({
      projects: ['riverbend'],
      branches: [{ key: 'riverbend/fix/map', label: 'riverbend/fix/map' }],
    });
  });

  it("offers the project of an open worktree's lane on the canvas, but not its branch", () => {
    const lane = worldWith({
      worktrees: [makeWorktree({ id: 'riverbend-alpha', project: 'riverbend', branch: 'fix/map' })],
    });
    expect(filterOptions(lane, noFilters(), ['desk'])).toEqual({
      projects: ['riverbend'],
      branches: [],
    });
  });

  it('offers the whole Desk whatever the agent status filter hides', () => {
    // No desk agent is terminated, so this filter draws nothing.
    const filters: Filters = { ...noFilters(), agentStatus: 'terminated' };
    expect(filterOptions(desk, filters, ['desk'])).toEqual(
      filterOptions(desk, noFilters(), ['desk']),
    );
    expect(filterOptions(desk, filters, ['desk']).projects).toEqual(['northwind']);
  });

  it('offers the union when the canvas and the list are both on screen', () => {
    expect(filterOptions(desk, noFilters(), ['desk', 'list'])).toEqual({
      projects: ['maelstrom', 'northwind'],
      branches: [
        { key: 'maelstrom/feat/ui', label: 'maelstrom/feat/ui' },
        { key: 'northwind/feat/orders', label: 'northwind/feat/orders' },
      ],
    });
  });

  it('keeps offering a selected project and branch that the view does not hold', () => {
    // Picked on Tasks, then the user switches to the Desk: the filter stays.
    const filters = { ...noFilters(), projects: ['maelstrom'], branch: 'maelstrom/feat/ui' };
    expect(filterOptions(desk, filters, ['desk'])).toEqual({
      projects: ['maelstrom', 'northwind'],
      branches: [{ key: 'maelstrom/feat/ui', label: 'feat/ui' }],
    });
  });

  it('drops a selected branch that nothing in the world names', () => {
    const filters = { ...noFilters(), branch: 'northwind/feat/gone' };
    expect(filterOptions(desk, filters, ['desk', 'list']).branches).toEqual([
      { key: 'maelstrom/feat/ui', label: 'maelstrom/feat/ui' },
      { key: 'northwind/feat/orders', label: 'northwind/feat/orders' },
    ]);
  });
});
