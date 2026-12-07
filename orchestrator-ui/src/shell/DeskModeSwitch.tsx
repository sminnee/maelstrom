import { DESK_MODES, type DeskMode } from '../nav/location';
import { useGo, useLoc } from '../nav/useNav';
import { SegmentedControl } from '../ui/SegmentedControl';

const MODE_LABELS: Record<DeskMode, string> = { graph: 'Graph', kanban: 'Kanban', list: 'List' };

/** The **Desk mode** switch: one icon segment for each of `modes`. A phone has no kanban. */
export function DeskModeSwitch({ modes = DESK_MODES }: { modes?: readonly DeskMode[] }) {
  const { mode, card } = useLoc();
  const go = useGo();
  return (
    <SegmentedControl
      label="Desk mode"
      items={modes.map((m) => ({ id: m, label: MODE_LABELS[m], icon: m }))}
      pressed={mode}
      onPress={(next) =>
        go({
          view: 'desk',
          mode: next,
          // Only the graph draws a worktree card: the other modes have no box to open it from.
          card: next !== 'graph' && card?.kind === 'worktree' ? null : card,
        })
      }
    />
  );
}
