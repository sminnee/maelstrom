import { ProjectMenu } from '../projects/ProjectMenu';
import { useWorld } from '../api/useWorld';
import { useLayoutMode } from '../layout/useLayoutMode';
import { showsProject } from '../selectors/filters';
import { ZONES } from '../protocol/progress';
import { emptyZoneWords, zoneLabel, zoneTabLabel } from '../selectors/deck';
import { useDeck } from './useDeck';
import { cardOf } from '../nav/useCard';
import { toHref, withLoc } from '../nav/location';
import { useGo, useLoc } from '../nav/useNav';
import { actionIcon } from '../ui/actionIcons';
import { AppButton } from '../ui/AppButton';
import { ProjectWarningMark } from '../ui/ProjectWarningMark';
import type { GraphNode } from '../selectors/graph';
import { LaneTick } from '../canvas/LaneTick';
import { DeckRow } from './DeckRow';
import styles from './DeckList.module.css';

/** The rows the zone tabs control, so a screen reader can follow the pair. */
const DECK_PANEL_ID = 'deck-rows';

/**
 * The desk as a list, tabbed by zone: the list **Desk mode**, and the narrow layout's desk.
 * With the deck's lanes, a lane tick and the project's name head each project's rows.
 */
export function DeckList() {
  const { status, errors, retry } = useWorld();
  const deck = useDeck();
  const loc = useLoc();
  const { zone } = loc;
  const go = useGo();
  const showProject = showsProject(loc.filters);
  // Only a phone needs the short tab words: off it, each tab has room for its full label.
  const tabLabel = useLayoutMode() === 'narrow' ? zoneTabLabel : zoneLabel;

  if (status === 'loading') {
    return (
      <div className={styles.frame} data-testid="deck-loading">
        Loading the world…
      </div>
    );
  }
  if (status === 'error') {
    return (
      <div className={styles.frame} role="alert" data-testid="deck-error">
        <div>Could not load the world: {errors[0]?.message ?? 'unknown error'}</div>
        <AppButton icon={actionIcon('retry')} onClick={retry}>
          Retry
        </AppButton>
      </div>
    );
  }

  const rows = deck.zones[zone];
  const row = (node: GraphNode, named: boolean) => (
    <DeckRow
      key={node.id}
      node={node}
      showProject={named}
      to={toHref(withLoc(loc, { card: cardOf(node) }))}
    />
  );
  return (
    <div className={styles.deck} data-testid="deck-list">
      <div className={styles.tabs} role="tablist" aria-label="Progress">
        {ZONES.map((z) => (
          <button
            key={z}
            type="button"
            role="tab"
            className={`${styles.tab} nowrap`}
            aria-selected={z === zone}
            aria-controls={DECK_PANEL_ID}
            tabIndex={z === zone ? 0 : -1}
            data-zone={z}
            aria-label={`${zoneLabel(z)} ${deck.counts[z]}`}
            title={zoneLabel(z)}
            onClick={() => go({ zone: z })}
          >
            {tabLabel(z)}
            <span className={styles.count}>{deck.counts[z]}</span>
          </button>
        ))}
      </div>
      <div className={styles.rows} role="tabpanel" id={DECK_PANEL_ID}>
        {rows.length === 0 ? (
          <p className={styles.empty} data-testid="deck-empty">
            {emptyZoneWords(zone)}
          </p>
        ) : deck.lanes.length > 0 ? (
          deck.lanes.map((lane) => {
            const laneRows = lane.zones[zone];
            if (laneRows.length === 0) return null;
            return (
              <section key={lane.id} aria-label={lane.label} data-lane={lane.id}>
                {/* The menu is beside the heading, not in it: its items are not the heading's name. */}
                <div className={styles.laneHead}>
                  <h3 className={styles.laneTitle}>
                    <LaneTick colour={lane.colour} />
                    <span className="truncate">{lane.label}</span>
                    <ProjectWarningMark warnings={lane.warnings} />
                    <span className={styles.count}>{laneRows.length}</span>
                  </h3>
                  {lane.id && <ProjectMenu project={lane.id} />}
                </div>
                {/* A row under a subheading does not name its project: the subheading does. */}
                {laneRows.map((node) => row(node, false))}
              </section>
            );
          })
        ) : (
          rows.map((node) => row(node, showProject))
        )}
      </div>
    </div>
  );
}
