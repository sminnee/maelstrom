import { useResume } from '../api/agents';
import { useWorldSelect } from '../api/worldStore';
import type { Agent } from '../protocol/entities';
import { startsNewSession } from '../selectors/graph';
import { useLaunchOptions } from './useLaunchOptions';
import { actionIcon } from '../ui/actionIcons';
import type { SplitOption } from '../ui/SplitButton';

/**
 * The resume options of an agent that is not live: Resume, Resume and
 * compact, and for a task's agent a **New session**. Resume is the default.
 * The expanded node's Resume and the session head's both read this list.
 */
export function useResumeOptions(agent: Agent | undefined): SplitOption[] {
  const resume = useResume();
  const { task, opens } = useWorldSelect((w) => {
    const task = agent?.taskId ? w.tasks[agent.taskId] : undefined;
    return {
      task,
      opens: task !== undefined && startsNewSession(task, w.tasks, Object.values(w.agents)),
    };
  });
  // A New session is in the menu, never the main segment, which stays Resume.
  const newSession = useLaunchOptions(opens ? task : undefined, {
    newSession: true,
  }).map((option) => ({ ...option, isDefault: false }));
  if (!agent) return [];
  return [
    {
      label: 'Resume',
      icon: actionIcon('resume'),
      processing: 'Resuming',
      run: () => resume.mutateAsync({ agentId: agent.id }),
    },
    {
      label: 'Resume and compact',
      processing: 'Resuming',
      run: () => resume.mutateAsync({ agentId: agent.id, compact: true }),
    },
    ...newSession,
  ];
}
