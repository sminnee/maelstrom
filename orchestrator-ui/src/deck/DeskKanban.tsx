import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { useOperationEnd } from '../api/operations';
import { useSetStatus } from '../api/tasks';
import { useWorld } from '../api/useWorld';
import { useCloseWorktree } from '../api/worktrees';
import { CloseChip } from '../canvas/CloseChip';
import { deskLanes, rank, type Closable, type DeskLane } from '../canvas/lanes';
import { LaneHead } from '../canvas/LaneHead';
import type { NodeLook } from '../canvas/nodeLook';
import { projectOrder } from '../selectors/laneColour';
import { ZONES, type Zone } from '../protocol/progress';
import { attentionNodes } from '../selectors/attention';
import { endReason, refusedClose } from '../selectors/operations';
import { useOperationList } from '../console/useConsole';
import type { Worktree } from '../protocol/entities';
import { dropStatus, zoneLabel } from '../selectors/deck';
import { deriveGraph, type GraphNode } from '../selectors/graph';
import { cardOf, useCard } from '../nav/useCard';
import { toHref, withLoc } from '../nav/location';
import { useLoc } from '../nav/useNav';
import { actionIcon } from '../ui/actionIcons';
import { AppButton } from '../ui/AppButton';
import { ProjectWarningMark } from '../ui/ProjectWarningMark';
import { useBulkRun } from '../ui/useBulkRun';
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
  const { expandedNodeId, open } = useCard();
  const setStatus = useSetStatus();
  const closeWorktree = useCloseWorktree();
  const operationEnd = useOperationEnd();
  const bulk = useBulkRun();
  const ops = useOperationList();
  // Close all stops when the board leaves.
  const abort = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    abort.current = controller;
    return () => controller.abort();
  }, []);
  // The lanes whose Done cell shows every done node.
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(new Set());
  // The lanes whose Done cell lists each closable worktree and its done nodes.
  const [closeOpen, setCloseOpen] = useState<ReadonlySet<string>>(new Set());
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

  /** A lane's closable worktrees, split by whether their latest close ended badly. */
  const closeState = (lane: DeskLane) => {
    const refused: { worktree: Worktree; reason: string }[] = [];
    const closable: Closable[] = [];
    for (const c of lane.closable) {
      const op = refusedClose(ops, c.worktree.id);
      if (op) refused.push({ worktree: c.worktree, reason: endReason(op) });
      else closable.push(c);
    }
    return { refused, closable };
  };

  /**
   * Close the lane's closable worktrees in turn. Each close ends before the next starts:
   * the server locks per worktree, not per repository. A refused close loses no work, so
   * there is no confirm. A refused start says so over the board.
   */
  const closeAll = async (targets: Closable[]) => {
    const signal = abort.current!.signal;
    const { failure } = await bulk.run(targets, async ({ worktree }: Closable) => {
      const { operationId } = await closeWorktree.mutateAsync({ worktreeId: worktree.id });
      await operationEnd(operationId, signal);
    });
    if (failure && !signal.aborted) setDropError(failure);
  };
  const toggleIn = (setter: typeof setUnfolded) => (laneId: string) =>
    setter((prev) => {
      const next = new Set(prev);
      if (!next.delete(laneId)) next.add(laneId);
      return next;
    });
  const toggleFold = toggleIn(setUnfolded);
  const toggleClose = toggleIn(setCloseOpen);

  const count = (zone: Zone) =>
    lanes.reduce((n, lane) => n + lane.nodes.filter(({ look }) => look.zone === zone).length, 0);

  const openWorktree = (w: Worktree) => open({ kind: 'worktree', id: w.id }, false);

  const card = ({ node, look }: { node: GraphNode; look: NodeLook }) => (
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
  );

  const cell = (lane: DeskLane, zone: Zone) => {
    const list = lane.nodes
      .filter(({ look }) => look.zone === zone)
      .sort((a, b) => rank(a) - rank(b));
    // The Done zone folds to three rows and a count, which unfolds.
    const unfold = unfolded.has(lane.id);
    const shown = zone === 'done' && !unfold ? list.slice(0, DONE_SHOWN) : list;
    const more = zone === 'done' ? list.length - DONE_SHOWN : 0;
    // A worktree whose close was refused leaves the count for a row of its own.
    const { refused, closable } =
      zone === 'done' ? closeState(lane) : { refused: [], closable: [] };
    const closeShown = closeOpen.has(lane.id);
    return (
      <section
        key={zone}
        className={styles.cell}
        aria-label={`${zoneLabel(zone)}, ${lane.label}`}
        {...dropCell(zone, lane.id)}
      >
        {shown.map(card)}
        {more > 0 && (
          <button
            type="button"
            className={`bareButton ${styles.more} ${styles.fold}`}
            aria-expanded={unfold}
            onClick={() => toggleFold(lane.id)}
          >
            {unfold ? `Fold ${more} done` : `${more} more done`}
          </button>
        )}
        {closable.length > 0 && (
          <div className={styles.more}>
            <button
              type="button"
              className={`bareButton ${styles.fold}`}
              aria-expanded={closeShown}
              onClick={() => toggleClose(lane.id)}
            >
              {closable.length} can close
            </button>
            <AppButton
              variant="quiet"
              className={styles.act}
              icon={actionIcon('closeWorktree')}
              disabled={bulk.busy}
              processingChildren="Closing…"
              onClick={() => closeAll(closable)}
            >
              Close all
            </AppButton>
          </div>
        )}
        {closeShown && closable.length > 0 && (
          <div className={styles.closing} role="group" aria-label={`Can close, ${lane.label}`}>
            {closable.map(({ worktree, reason, nodes }) => (
              <div key={worktree.id} className={styles.closingRow}>
                <CloseChip worktree={worktree} reason={reason} onOpen={openWorktree} />
                {nodes.map(card)}
              </div>
            ))}
          </div>
        )}
        {refused.length > 0 && (
          <div className={styles.refused} role="group" aria-label={`Not closed, ${lane.label}`}>
            {refused.map(({ worktree, reason }) => (
              <CloseChip
                key={worktree.id}
                worktree={worktree}
                reason={reason}
                onOpen={openWorktree}
              />
            ))}
          </div>
        )}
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
