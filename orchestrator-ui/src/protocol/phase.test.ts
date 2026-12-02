import { describe, expect, it } from 'vitest';
import { isActionable, KNOWN_COMMANDS, phaseForCommand, phaseForTask } from './phase';
import { makeAgent, makeTask } from '../fake/fixtures';

describe('phaseForCommand', () => {
  it.each([
    ['shape', 'shape'],
    ['plan-task', 'shape'],
    ['plan-next-step', 'plan'],
    ['watch-pr', 'land'],
    // An execute task runs no skill, so an empty command is the ordinary build case.
    ['', 'build'],
  ])('%j → %s', (command, phase) => {
    expect(phaseForCommand(command)).toBe(phase);
  });

  it.each(['some-other-skill', 'watch-prs', 'comand', 'impeccable shape'])(
    '%j has no phase',
    (command) => {
      expect(phaseForCommand(command)).toBeNull();
    },
  );

  it('gives every suggested command a phase', () => {
    // Asserted, or an emptied shortlist would pass on an empty loop.
    expect(KNOWN_COMMANDS.length).toBeGreaterThan(0);
    for (const command of KNOWN_COMMANDS) {
      expect(phaseForCommand(command), command).not.toBeNull();
    }
  });
});

describe('phaseForTask', () => {
  const planning = makeTask({ command: '', mode: 'plan' });

  it('plans while a plan-mode task has not started', () => {
    expect(phaseForTask({ ...planning, status: 'todo' })).toBe('plan');
  });

  // A server restart drops exited agents; the finished task stays built.
  it.each(['in-progress', 'built'] as const)(
    'builds when a %s plan-mode task has no agent',
    (status) => {
      expect(phaseForTask({ ...planning, status })).toBe('build');
    },
  );

  it.each(['', 'plan'] as const)('plans while its agent is in mode %j', (permissionMode) => {
    expect(phaseForTask(planning, makeAgent({ permissionMode }))).toBe('plan');
  });

  it.each(['auto', 'normal'] as const)('builds once its agent is in mode %j', (permissionMode) => {
    expect(phaseForTask(planning, makeAgent({ permissionMode }))).toBe('build');
  });

  it.each([
    ['plan-task', 'shape'],
    ['watch-pr', 'land'],
    ['some-other-skill', null],
  ])("keeps %j's own phase in plan mode", (command, phase) => {
    const task = makeTask({ command, mode: 'plan' });
    expect(phaseForTask(task, makeAgent({ permissionMode: 'plan' }))).toBe(phase);
  });

  it('reads a task outside plan mode from its command alone', () => {
    const task = makeTask({ command: '', mode: 'auto' });
    expect(phaseForTask(task, makeAgent({ permissionMode: 'plan' }))).toBe('build');
  });
});

describe('isActionable', () => {
  const done = makeTask({ id: 'A', status: 'merged' });
  const open = makeTask({ id: 'B', status: 'in-progress' });

  it('is true for a todo task whose follows are all done', () => {
    const task = makeTask({ id: 'C', status: 'todo', follows: ['A'] });
    expect(isActionable(task, { A: done, B: open, C: task })).toBe(true);
  });

  it.each([
    ['built', true],
    ['published', true],
    ['in-progress', false],
    ['cancelled', false],
  ] as const)('frees a follower of a %s task: %s', (status, expected) => {
    const followed = makeTask({ id: 'A', status });
    const task = makeTask({ id: 'C', status: 'todo', follows: ['A'] });
    expect(isActionable(task, { A: followed, C: task })).toBe(expected);
  });

  it('is false while the build of a followed task has not ended', () => {
    const task = makeTask({ id: 'C', status: 'todo', follows: ['A', 'B'] });
    expect(isActionable(task, { A: done, B: open, C: task })).toBe(false);
  });

  it.each(['merged', 'cancelled', 'template'] as const)('is false when %s', (status) => {
    const task = makeTask({ id: 'C', status });
    expect(isActionable(task, { C: task })).toBe(false);
  });
});
