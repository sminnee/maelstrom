import { ZoomTools } from '../canvas/ZoomTools';
import { useLoc } from '../nav/useNav';
import { DeskModeSwitch } from './DeskModeSwitch';
import { FilterTools } from './FilterTools';
import styles from './DeskTools.module.css';

/**
 * The desk tools, at the top of the desk: the mode switch, the filter tools,
 * and in graph mode the zoom tools on the right.
 */
export function DeskTools() {
  const { mode } = useLoc();
  return (
    <div className={styles.bar} data-testid="desk-tools">
      <DeskModeSwitch />
      <FilterTools view="desk" />
      <span className={styles.spacer} />
      {mode === 'graph' && <ZoomTools />}
    </div>
  );
}
