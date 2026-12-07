import { useMemo, useState, type DragEvent } from 'react';
import { useSetStatus } from '../api/tasks';
import { useWorld } from '../api/useWorld';
import { deskLanes, rank, type DeskLane } from '../canvas/lanes';
import { LaneHead } from '../canvas/LaneHead';
import { projectOrder } from '../selectors/laneColour';
import { ZONES, type Zone } from '../protocol/progress';
import { attentionNodes } from '../selectors/attention';
import { dropStatus, zoneLabel } from '../selectors/deck';
import { deriveGraph, type GraphNode } from '../selectors/graph';
import { cardOf, useCard } from '../nav/useCard';
import { toHref, withLoc } from '../nav/location';
import { useLoc } from '../nav/useNav';
import { actionIcon } from '../ui/actionIcons';
import { AppButton } from '../ui/AppButton';
import { ProjectWarningMark } from '../ui/ProjectWarningMark';
import { KanbanCard } from './KanbanCard';
import listStyles from './DeckList.module.css';
import styles from './DeskKanban.module.css';

/** The rows the Done zone shows. The rest fold into a count. */
const DONE_SHOWN = 3;

/**
 * The desk in kanban mode: one lane per project, across one column per zone.
 * The lanes, their colours and the nodes they draw are the graph's. `dropStatus`
 * rules each drop.
 */
export function DeskKanban() {
  const { world, status, errors, retry } = useWorld();
  const loc = useLoc();
  const { expandedNodeId } = useCard();
  const setStatus = useSetStatus();
  const lanes = useMemo(
    () => deskLanes(deriveGraph(world, { filters: loc.filters }), projectOrder(world)),
    [world, loc.filters],
  );
  // The node the attention tag goes to first has the one Seal action of the view.
  const firstAttention = useMemo(
    () => attentionNodes(lanes.flatMap((lane) => lane.nodes.map(({ node }) => node)))[0]?.id,
    [lanes],
  );
  // The node in the drag. `dataTransfer` cannot be read during a drag over, only on the drop.
  const [dragged, setDragged] = useState<GraphNode | null>(null);
  const [over, setOver] = useState<{ zone: Zone; lane: string } | null>(null);
  // A refused write says so over the board.
  const [dropError, setDropError] = useState<string | null>(null);

  if (status === 'loading') {
    return (
      <div className={listStyles.frame} data-testid="deck-loading">
        Loading the world…
      </div>
    );
  }
  if (status === 'error') {
    return (
      <div className={listStyles.frame} role="alert">
        <div>Could not load the world: {errors[0]?.message ?? 'unknown error'}</div>
        <AppButton icon={actionIcon('retry')} onClick={retry}>
          Retry
        </AppButton>
      </div>
    );
  }

  /** The status a drop of the dragged card on a cell sets. A drop stays in its own lane. */
  const target = (zone: Zone, lane: string) =>
    dragged && dragged.groupId === lane ? dropStatus(dragged, zone, world.tasks) : null;
  const endDrag = () => {
    setDragged(null);
    setOver(null);
  };

  const dropCell = (zone: Zone, lane: string) => {
    const accepts = target(zone, lane) !== null;
    return {
      'data-zone': zone,
      'data-lane': lane,
      'data-drop': (accepts && over?.zone === zone && over.lane === lane) || undefined,
      onDragOver: (e: DragEvent) => {
        if (!accepts) return;
        // Cancelling the drag over is what makes the cell a drop target.
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        setOver({ zone, lane });
      },
      onDragLeave: (e: DragEvent) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(null);
      },
      onDrop: (e: DragEvent) => {
        e.preventDefault();
        const node = dragged;
        const next = target(zone, lane);
        endDrag();
        if (!node?.task || !next) return;
        setDropError(null);
        setStatus
          .mutateAsync({ taskId: node.task.id, status: next })
          .catch((err: unknown) => setDropError(err instanceof Error ? err.message : String(err)));
      },
    };
  };

  const count = (zone: Zone) =>
    lanes.reduce((n, lane) => n + lane.nodes.filter(({ look }) => look.zone === zone).length, 0);

  const cell = (lane: DeskLane, zone: Zone) => {
    const list = lane.nodes
      .filter(({ look }) => look.zone === zone)
      .sort((a, b) => rank(a) - rank(b));
    // The Done zone folds to three rows and a count.
    const shown = zone === 'done' ? list.slice(0, DONE_SHOWN) : list;
    const more = list.length - shown.length;
    const close = zone === 'done' ? lane.closable.length : 0;
    return (
      <section
        key={zone}
        className={styles.cell}
        aria-label={`${zoneLabel(zone)}, ${lane.label}`}
        {...dropCell(zone, lane.id)}
      >
        {shown.map(({ node, look }) => (
          <KanbanCard
            key={node.id}
            node={node}
            look={look}
            selected={node.id === expandedNodeId}
            primary={node.id === firstAttention}
            to={toHref(withLoc(loc, { card: cardOf(node) }))}
            onDragStart={() => setDragged(node)}
            onDragEnd={endDrag}
          />
        ))}
        {more > 0 && <div className={styles.more}>{more} more done</div>}
        {close > 0 && <div className={styles.more}>{close} can close</div>}
      </section>
    );
  };

  return (
    // The board scrolls, so the error sits in a frame round it that does not.
    <div className={styles.frame} data-testid="desk-kanban">
      {dropError && (
        <div className={styles.dropError} role="alert">
          {dropError}
          <AppButton
            icon={actionIcon('dismiss')}
            variant="quiet"
            onClick={() => setDropError(null)}
          >
            Dismiss
          </AppButton>
        </div>
      )}
      <div className={styles.board}>
        <div className={styles.heads}>
          {ZONES.map((zone) => (
            <h2 key={zone} className={styles.zoneHead} data-zone={zone}>
              {zoneLabel(zone)}
              <b data-testid="zone-count">{count(zone)}</b>
            </h2>
          ))}
        </div>
        {lanes.map((lane) => (
          <div
            key={lane.id}
            role="group"
            aria-label={lane.label}
            className={styles.lane}
            data-lane={lane.id}
          >
            <h3 className={styles.laneHead}>
              <LaneHead lane={lane} />
              <ProjectWarningMark warnings={lane.warnings} />
              <span
                className={styles.laneBar}
                data-dashed={lane.dashed || undefined}
                style={{ '--lane': lane.colour } as React.CSSProperties}
                aria-hidden="true"
              />
            </h3>
            <div className={styles.row}>{ZONES.map((zone) => cell(lane, zone))}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
