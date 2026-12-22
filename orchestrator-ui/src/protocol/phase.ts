import type { Agent, Phase, Task } from './entities';
import { buildEnded } from './entities';
import type { TaskId } from './ids';

/**
 * The phase each command puts a task in. A command that sets a session or a
 * document up, rather than moving a task through a phase, is not a key.
 */
const PHASES = {
  shape: 'shape',
  'plan-task': 'shape',
  tidy: 'shape',
  'plan-next-step': 'plan',
  'watch-pr': 'land',
} as const satisfies Record<string, Phase>;

/**
 * The commands the editor suggests. The field is free text, so any command
 * may be typed in full.
 */
export const KNOWN_COMMANDS = [
  'shape',
  'plan-task',
  'tidy',
  'plan-next-step',
  'watch-pr',
] as const satisfies readonly (keyof typeof PHASES)[];

/**
 * The phase a task's `command` puts it in. `phaseForTask` is the full reading;
 * the phase is never sent on the wire.
 */
export function phaseForCommand(command: string): Phase | null {
  // An execute task runs no skill, so no command is the ordinary build case.
  if (command === '') return 'build';
  return (PHASES as Record<string, Phase>)[command] ?? null;
}

/**
 * The phase a task is in now. A plan-mode build task plans until its agent
 * leaves plan mode — which plan approval does — and then builds. Any other
 * phase, or none, is the command's alone: the mode does not change that work.
 *
 * With no agent, only a task not yet started reads as planning. A finished
 * task's agent can leave the world, and the task did not go back to planning.
 */
export function phaseForTask(
  task: Pick<Task, 'command' | 'mode' | 'status'>,
  agent?: Pick<Agent, 'permissionMode'>,
): Phase | null {
  const phase = phaseForCommand(task.command);
  if (task.mode !== 'plan' || phase !== 'build') return phase;
  if (!agent) return task.status === 'todo' ? 'plan' : phase;
  return agent.permissionMode === '' || agent.permissionMode === 'plan' ? 'plan' : phase;
}

/**
 * A phase as the operator reads it. Imperative, because a phase is work to do
 * — which is what keeps it from reading as an agent state ("Working", "Idle")
 * on a node that shows both.
 */
export function phaseLabel(phase: Phase): string {
  return phase[0]!.toUpperCase() + phase.slice(1);
}

/** May maelstrom launch this task now. Same rule as the notebook. */
export function isActionable(
  task: Pick<Task, 'status' | 'done' | 'follows'>,
  tasks: Record<TaskId, Pick<Task, 'status'>>,
): boolean {
  if (task.done || task.status === 'cancelled' || task.status === 'template') return false;
  return task.follows.every((id) => buildEnded(tasks[id]));
}
