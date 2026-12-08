import { usePutOnDesk, useTakeOffDesk } from '../api/desk';
import { deskIdForTask } from '../protocol/deskId';
import type { TaskId } from '../protocol/ids';
import { Toggle } from '../ui/Toggle';

/** Shows if a task is on the desk; a click flips it. `hideLabel` keeps "On desk" as its name only. */
export function DeskToggle({
  taskId,
  onDesk,
  hideLabel = false,
}: {
  taskId: TaskId;
  onDesk: boolean;
  hideLabel?: boolean;
}) {
  const putOnDesk = usePutOnDesk();
  const takeOffDesk = useTakeOffDesk();
  return (
    <Toggle
      label="On desk"
      hideLabel={hideLabel}
      on={onDesk}
      onChange={() => (onDesk ? takeOffDesk : putOnDesk).mutateAsync({ id: deskIdForTask(taskId) })}
    />
  );
}
