import { IconButton } from '../ui/IconButton';
import { useDeskViewStore } from './deskViewStore';
import styles from './ZoomTools.module.css';

/** The zoom tools of the desk graph: −, the zoom in per cent, + and Fit. */
export function ZoomTools() {
  const zoom = useDeskViewStore((s) => s.zoom);
  const fitted = useDeskViewStore((s) => s.fitted);
  const step = useDeskViewStore((s) => s.step);
  const fit = useDeskViewStore((s) => s.fit);
  return (
    <div className={styles.zoomer} role="group" aria-label="Zoom">
      <IconButton label="Zoom out" icon="minus" onClick={() => step(-1)} />
      <output className={styles.value} aria-label="Zoom level">
        {Math.round(zoom * 100)}%
      </output>
      <IconButton label="Zoom in" icon="plus" onClick={() => step(1)} />
      <IconButton
        label={fitted ? 'Zoom to 100 %' : 'Fit the width'}
        icon="fit"
        onClick={() => fit()}
      />
    </div>
  );
}
