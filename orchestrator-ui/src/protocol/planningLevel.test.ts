import { describe, expect, it } from 'vitest';
import type { TaskSkill } from './entities';
import { PLANNING_LEVELS, choiceForFields, choicesFor, fieldsForLevel } from './planningLevel';

const PROVISION: TaskSkill = {
  label: 'Provision project',
  command: 'provision-project',
  mode: 'normal',
};

describe('the planning level', () => {
  it('writes the command and mode pair each level stands for', () => {
    // The table in docs/dev/orchestrator-ui.md, "Starting new work". High and
    // None mirror `mode_for_command` in task.py; Regular has no equivalent
    // there, which is why the level is a UI-side reading and not a wire field.
    expect(fieldsForLevel('high')).toEqual({ command: 'plan-task', mode: 'normal' });
    expect(fieldsForLevel('regular')).toEqual({ command: '', mode: 'plan' });
    expect(fieldsForLevel('none')).toEqual({ command: '', mode: 'auto' });
  });

  it('reads a level back off the pair it wrote, for every level', () => {
    // The round trip is what lets the radio and the two fields be one value
    // read two ways rather than two values kept in sync.
    const choices = choicesFor([]);
    for (const level of PLANNING_LEVELS) {
      expect(choiceForFields(fieldsForLevel(level), choices)?.key).toBe(level);
    }
  });

  it('reads no choice from a pair no level or skill stands for', () => {
    const choices = choicesFor([PROVISION]);
    // An execute task under `normal`: legal in the notebook, and off this map.
    // The dialog shows N/A for it rather than silently moving the fields.
    expect(choiceForFields({ command: '', mode: 'normal' }, choices)).toBeNull();
    // The right mode for a command the map does not hold.
    expect(choiceForFields({ command: 'watch-pr', mode: 'normal' }, choices)).toBeNull();
    // The right command under the wrong mode, for a level and for a skill.
    expect(choiceForFields({ command: 'plan-task', mode: 'auto' }, choices)).toBeNull();
    expect(choiceForFields({ command: 'provision-project', mode: 'plan' }, choices)).toBeNull();
  });

  it('offers each task skill after the levels, and reads its pair back as it', () => {
    const choices = choicesFor([PROVISION]);
    expect(choices.map((c) => c.label)).toEqual(['High', 'Regular', 'None', 'Provision project']);
    const skill = choices[3]!;
    expect(skill.fields).toEqual({ command: 'provision-project', mode: 'normal' });
    expect(choiceForFields(skill.fields, choices)).toBe(skill);
  });

  it('reads a pair a level names as the level, before a skill that copies it', () => {
    const copy: TaskSkill = { label: 'Plan hard', command: 'plan-task', mode: 'normal' };
    expect(choiceForFields(fieldsForLevel('high'), choicesFor([copy]))?.key).toBe('high');
  });
});
