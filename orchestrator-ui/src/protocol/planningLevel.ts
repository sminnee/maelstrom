import type { TaskSkill } from './entities';
import type { PermissionMode } from './modes';

/**
 * How much planning the work gets before it is built, highest first.
 *
 * `high` runs the `plan-task` skill and stops at its plan review. `regular`
 * runs the task itself under plan mode, so the agent proposes before it edits.
 * `none` runs it unattended.
 */
export const PLANNING_LEVELS = ['high', 'regular', 'none'] as const;

export type PlanningLevel = (typeof PLANNING_LEVELS)[number];

/** The two wire fields a level or a task skill stands for. */
export interface PlanningFields {
  command: string;
  mode: PermissionMode;
}

/**
 * The pair each level writes. Mirrors `mode_for_command` in `task.py` for
 * `high` and `none`; `regular` has no equivalent there, because an empty
 * command means `auto` in Python.
 *
 * That is why the level is a reading over `command` and `mode` rather than a
 * field of its own: the notebook already carries both, and a third field would
 * be a second source of truth for the same choice.
 */
const FIELDS: Record<PlanningLevel, PlanningFields> = {
  high: { command: 'plan-task', mode: 'normal' },
  regular: { command: '', mode: 'plan' },
  none: { command: '', mode: 'auto' },
};

/** What choosing a level writes to the task. Total over the levels. */
export function fieldsForLevel(level: PlanningLevel): PlanningFields {
  return FIELDS[level];
}

/** What each level is called on screen. */
const LABELS: Record<PlanningLevel, string> = {
  high: 'High',
  regular: 'Regular',
  none: 'None',
};

/**
 * One radio of the Planning field: a level, or one of the project's **Task
 * skills**. `key` is the level itself, or `skill:<index>` for a skill.
 */
export interface PlanningChoice {
  key: string;
  label: string;
  fields: PlanningFields;
}

/** The three levels, then the project's task skills in config order. */
export function choicesFor(skills: readonly TaskSkill[]): PlanningChoice[] {
  return [
    ...PLANNING_LEVELS.map((level) => ({
      key: level,
      label: LABELS[level],
      fields: FIELDS[level],
    })),
    ...skills.map((skill, index) => ({
      key: `skill:${index}`,
      label: skill.label,
      fields: { command: skill.command, mode: skill.mode },
    })),
  ];
}

/**
 * The choice a pair reads as, or `null` for a pair no choice stands for.
 *
 * Total over every pair, which is what lets the Advanced fields stay free: the
 * dialog says N/A rather than moving the fields to fit. The first match wins,
 * so a pair a level names reads as the level before any skill that copies it.
 */
export function choiceForFields(
  fields: PlanningFields,
  choices: readonly PlanningChoice[],
): PlanningChoice | null {
  return (
    choices.find(
      (choice) => choice.fields.command === fields.command && choice.fields.mode === fields.mode,
    ) ?? null
  );
}
