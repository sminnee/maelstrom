import { Link } from 'react-router';
import type { LocPatch } from '../nav/location';
import { useGo, useHrefFor, useLinkState, useLoc } from '../nav/useNav';
import { useAbout, useNewWork } from '../nav/useOverlays';
import { foremanTab } from '../selectors/tabs';
import { useAppStore } from '../store/store';
import type { View } from '../store/uiSlice';
import { Icon, type IconName } from '../ui/Icon';
import { Menu } from '../ui/Menu';
import { useWaits } from './useWaits';
import styles from './FootBar.module.css';

/** A place of the foot bar that is a link: a main view. */
const PLACES: { view: View; icon: IconName; label: string }[] = [
  { view: 'desk', icon: 'graph', label: 'Desk' },
  { view: 'needs', icon: 'bell', label: 'Needs you' },
  { view: 'list', icon: 'list', label: 'Tasks' },
];

/** The views the More menu holds: its place is marked on them. */
const IN_MORE: readonly View[] = ['comms', 'projects'];

/**
 * The **Foot bar** of the narrow layout: Desk, Needs you, Tasks, More, and New. It is under
 * each view, and never under a pushed screen. Needs you counts the waits, hidden at 0. More
 * is a menu of the other places: Comms, Projects, Chat, Console, and About.
 */
export function FootBar() {
  const { view } = useLoc();
  const { count } = useWaits();
  const go = useGo();
  const about = useAbout();
  const newWork = useNewWork();
  const openConsole = useAppStore((s) => s.openConsole);
  const leave: LocPatch = { card: null, panel: null };
  return (
    <nav className={styles.bar} aria-label="Places" data-testid="foot-bar">
      {PLACES.map((place) => (
        <Place key={place.view} {...place} on={view === place.view}>
          {place.view === 'needs' && count > 0 && (
            <b className={styles.count} data-testid="needs-count">
              <span className="srOnly">, </span>
              {count}
            </b>
          )}
        </Place>
      ))}
      <div className={styles.place} data-on={IN_MORE.includes(view) || undefined}>
        <Menu
          label="More"
          triggerClassName={styles.placeButton}
          chevron={false}
          text={
            <>
              <Icon name="more" size={20} />
              <span>More</span>
            </>
          }
          groups={[
            {
              items: [
                { label: 'Comms', icon: 'comm', onSelect: () => go({ view: 'comms', ...leave }) },
                {
                  label: 'Projects',
                  icon: 'file',
                  onSelect: () => go({ view: 'projects', ...leave }),
                },
                { label: 'Chat', icon: 'session', onSelect: () => go({ panel: foremanTab }) },
                { label: 'Console', icon: 'terminal', onSelect: () => openConsole() },
                { label: 'About', icon: 'history', onSelect: about.open },
              ],
            },
          ]}
        />
      </div>
      <button
        type="button"
        className={`bareButton ${styles.new}`}
        aria-label="New"
        onClick={() => newWork.open()}
      >
        <Icon name="plus" size={20} />
      </button>
    </nav>
  );
}

/** One place that is a view: an icon over its label. A move to it leaves the open screens. */
function Place({
  view,
  icon,
  label,
  on,
  children,
}: {
  view: View;
  icon: IconName;
  label: string;
  on: boolean;
  children?: React.ReactNode;
}) {
  const to = useHrefFor({ view, card: null, panel: null });
  const state = useLinkState();
  return (
    <Link
      to={to}
      state={state}
      className={`${styles.place} ${styles.placeButton}`}
      aria-current={on ? 'page' : undefined}
      data-on={on || undefined}
    >
      <Icon name={icon} size={20} />
      <span>{label}</span>
      {children}
    </Link>
  );
}
