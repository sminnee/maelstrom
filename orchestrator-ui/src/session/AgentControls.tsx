import { isLive } from '../selectors/graph';
import { SplitButton } from '../ui/SplitButton';
import { type EndOfWorkProps, useEndOfWork } from './useEndOfWork';
import { useResumeOptions } from './useResumeOptions';

/**
 * Resume, while the agent is not live, and the end-of-work control. A task's
 * agent that is not live also offers a **New session** in the Resume menu. The
 * session head draws these.
 *
 * `taskId` names the desk entry Off desk takes: a task node's own, else the
 * agent's task, else — for a free agent — the agent itself. A task with no
 * agent still goes off the desk, so `agent` is optional.
 *
 * `onTakenOffDesk` runs once Off desk has taken the entry off the desk, or once
 * a Dismiss starts: the card collapses.
 */
export function AgentControls({ agent, taskId, where, onTakenOffDesk }: EndOfWorkProps) {
  const endOfWork = useEndOfWork({ agent, taskId, where, onTakenOffDesk });
  const resume = useResumeOptions(agent && !isLive(agent) ? agent : undefined);
  return (
    <>
      {resume.length > 0 && (
        <SplitButton variant="quiet" menuLabel="More resume actions" options={resume} />
      )}
      <SplitButton variant="quiet" options={endOfWork} />
    </>
  );
}
