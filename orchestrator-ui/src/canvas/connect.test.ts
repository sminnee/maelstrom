import { describe, expect, it } from 'vitest';
import { makeAgent, makeTask, onDesk, worldWith } from '../fake/fixtures';
import type { Agent, Task } from '../protocol/entities';
import { deriveGraph } from '../selectors/graph';
import { noFilters } from '../selectors/filters';
import { linkWrite } from './connect';

const task = (id: string, follows: string[] = [], project = 'p1') =>
  makeTask({ id, notebookId: id, project, branch: `b-${id}`, follows });

/** The graph nodes of a world, by id, and the world's tasks. */
function desk(tasks: Task[], agents: Agent[] = []) {
  const world = worldWith({ tasks, agents, desk: onDesk(tasks) });
  const nodes = deriveGraph(world, { filters: noFilters() }).nodes;
  const node = (id: string) => nodes.find((n) => n.id === id)!;
  return { node, tasks: world.tasks };
}

describe('linkWrite', () => {
  it('makes the other task follow this one from the left handle, and keeps its links', () => {
    const { node, tasks } = desk([task('a'), task('b', ['x']), task('x')]);
    expect(linkWrite('follower', node('a'), node('b'), tasks)).toEqual({
      taskId: 'b',
      follows: ['x', 'a'],
    });
  });

  it('makes this task follow the other from the right handle, and keeps its links', () => {
    const { node, tasks } = desk([task('a', ['x']), task('b'), task('x')]);
    expect(linkWrite('followed', node('a'), node('b'), tasks)).toEqual({
      taskId: 'a',
      follows: ['x', 'b'],
    });
  });

  it('links two tasks of two projects', () => {
    const { node, tasks } = desk([task('a', [], 'p1'), task('b', [], 'p2')]);
    expect(linkWrite('followed', node('a'), node('b'), tasks)).toEqual({
      taskId: 'a',
      follows: ['b'],
    });
  });

  it('writes nothing for the node itself, or a link that exists', () => {
    const { node, tasks } = desk([task('a'), task('b', ['a'])]);
    expect(linkWrite('follower', node('a'), node('a'), tasks)).toBeNull();
    expect(linkWrite('follower', node('a'), node('b'), tasks)).toBeNull();
    expect(linkWrite('followed', node('b'), node('a'), tasks)).toBeNull();
  });

  it('writes nothing for a free agent', () => {
    const free = makeAgent({ id: 'free', taskId: '', project: 'p1', state: 'processing' });
    const { node, tasks } = desk([task('a')], [free]);
    expect(node('free').kind).toBe('freeAgent');
    expect(linkWrite('follower', node('a'), node('free'), tasks)).toBeNull();
    expect(linkWrite('followed', node('free'), node('a'), tasks)).toBeNull();
  });

  it('writes nothing for an opening node', () => {
    const { node, tasks } = desk([task('a'), task('b')]);
    const opening = { ...node('b'), kind: 'opening' as const, task: undefined };
    expect(linkWrite('follower', node('a'), opening, tasks)).toBeNull();
  });

  it('writes nothing for a link that closes a cycle, direct or through other tasks', () => {
    // c follows b, b follows a.
    const { node, tasks } = desk([task('a'), task('b', ['a']), task('c', ['b'])]);
    // a following c closes a -> c -> b -> a.
    expect(linkWrite('followed', node('a'), node('c'), tasks)).toBeNull();
    expect(linkWrite('follower', node('c'), node('a'), tasks)).toBeNull();
    // a following b closes a -> b -> a.
    expect(linkWrite('followed', node('a'), node('b'), tasks)).toBeNull();
    // c following a is no cycle: it is a second path.
    expect(linkWrite('followed', node('c'), node('a'), tasks)).toEqual({
      taskId: 'c',
      follows: ['b', 'a'],
    });
  });
});
