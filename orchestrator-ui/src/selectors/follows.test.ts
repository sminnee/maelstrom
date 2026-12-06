import { describe, expect, it } from 'vitest';
import type { Task } from '../protocol/entities';
import type { TaskRow } from '../api/types';
import { makeTask } from '../fake/fixtures';
import { followsAfterConnect, followsAfterDisconnect, followsReach } from './follows';

const byId = (tasks: Task[]) => Object.fromEntries(tasks.map((t) => [t.id, t]));
const ids = (tasks: TaskRow[]) => tasks.map((t) => t.id);

describe('followsReach', () => {
  it('lists what a task follows and what follows it, direct and indirect, nearest first', () => {
    const tasks = byId([
      makeTask({ id: 'A' }),
      makeTask({ id: 'B', follows: ['A'] }),
      makeTask({ id: 'C', follows: ['B'] }),
      makeTask({ id: 'D', follows: ['C'] }),
    ]);
    expect(ids(followsReach(tasks, 'B').before)).toEqual(['A']);
    expect(ids(followsReach(tasks, 'B').after)).toEqual(['C', 'D']);
    expect(ids(followsReach(tasks, 'D').before)).toEqual(['C', 'B', 'A']);
    expect(ids(followsReach(tasks, 'A').before)).toEqual([]);
  });

  it('reports a diamond once, and one depth in id order whatever the input order', () => {
    const shapes = [
      [
        makeTask({ id: 'A' }),
        makeTask({ id: 'C', follows: ['A'] }),
        makeTask({ id: 'B', follows: ['A'] }),
        makeTask({ id: 'D', follows: ['C', 'B'] }),
      ],
      [
        makeTask({ id: 'D', follows: ['B', 'C'] }),
        makeTask({ id: 'B', follows: ['A'] }),
        makeTask({ id: 'C', follows: ['A'] }),
        makeTask({ id: 'A' }),
      ],
    ];
    for (const shape of shapes) {
      const tasks = byId(shape);
      expect(ids(followsReach(tasks, 'A').after)).toEqual(['B', 'C', 'D']);
      expect(ids(followsReach(tasks, 'D').before)).toEqual(['B', 'C', 'A']);
    }
  });

  it('ends on a cycle and never lists the task itself', () => {
    const tasks = byId([
      makeTask({ id: 'A', follows: ['B'] }),
      makeTask({ id: 'B', follows: ['A'] }),
    ]);
    expect(ids(followsReach(tasks, 'A').before)).toEqual(['B']);
    expect(ids(followsReach(tasks, 'A').after)).toEqual(['B']);
  });

  it('skips an id with no task', () => {
    const tasks = byId([makeTask({ id: 'B', follows: ['gone'] })]);
    expect(followsReach(tasks, 'B').before).toEqual([]);
  });
  it('lists a task reachable at two depths once, at the nearer', () => {
    const tasks = byId([
      makeTask({ id: 'A' }),
      makeTask({ id: 'B', follows: ['A'] }),
      makeTask({ id: 'C', follows: ['B'] }),
      makeTask({ id: 'D', follows: ['C', 'A'] }),
    ]);
    expect(ids(followsReach(tasks, 'D').before)).toEqual(['A', 'C', 'B']);
  });

  it('orders one depth by the number in the id, not its characters', () => {
    const tasks = byId([
      makeTask({ id: 'MAEL-52' }),
      makeTask({ id: 'MAEL-52.10', follows: ['MAEL-52'] }),
      makeTask({ id: 'MAEL-52.9', follows: ['MAEL-52'] }),
    ]);
    expect(ids(followsReach(tasks, 'MAEL-52').after)).toEqual(['MAEL-52.9', 'MAEL-52.10']);
  });
});

describe('followsAfterConnect', () => {
  it('adds the followed id to what the target already follows', () => {
    expect(followsAfterConnect(['northwind/NORT-1'], 'northwind/NORT-7')).toEqual([
      'northwind/NORT-1',
      'northwind/NORT-7',
    ]);
  });

  it('writes the first wire onto a task that follows nothing', () => {
    expect(followsAfterConnect([], 'northwind/NORT-7')).toEqual(['northwind/NORT-7']);
  });

  // Dragging the same wire twice must not write the id twice.
  it('leaves a wire that is already there alone', () => {
    expect(followsAfterConnect(['northwind/NORT-7'], 'northwind/NORT-7')).toEqual([
      'northwind/NORT-7',
    ]);
  });
});

describe('followsAfterDisconnect', () => {
  it('drops the followed id and keeps the rest', () => {
    expect(
      followsAfterDisconnect(['northwind/NORT-1', 'northwind/NORT-7'], 'northwind/NORT-7'),
    ).toEqual(['northwind/NORT-1']);
  });

  it('clears the last wire to an empty list, which is a real edit', () => {
    expect(followsAfterDisconnect(['northwind/NORT-7'], 'northwind/NORT-7')).toEqual([]);
  });

  it('leaves a list that never held the id alone', () => {
    expect(followsAfterDisconnect(['northwind/NORT-1'], 'northwind/NORT-7')).toEqual([
      'northwind/NORT-1',
    ]);
  });
});
