import { activeFilterCount } from '../selectors/filterCount';
import { noListFilters } from '../selectors/taskList';
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { useOwnHost } from '../api/host';
import { useWorld } from '../api/useWorld';
import type { Worktree } from '../protocol/entities';
import { actionIcon } from '../ui/actionIcons';
import { AppButton } from '../ui/AppButton';
import { focusedTaskId } from '../selectors/tabs';
import { usedByParent } from '../selectors/worktrees';
import { useBody } from '../layout/useBody';
import { useEscape } from '../ui/useEscape';
import { useAppStore } from '../store/store';
import { cardOf, useCard } from '../nav/useCard';
import { useLoc } from '../nav/useNav';
import { DeskWorld } from './DeskWorld';
import { GEOMETRY, type Stop } from './lanes';
import { EXPANDED_REACH, NodeCard, shapeRect, type Rect } from './NodeCard';
import { SelectionBar } from './SelectionBar';
import { useDeskViewStore } from './deskViewStore';
import { useDeskLayout } from './useDeskLayout';
import { useLinkDrag } from './useLinkDrag';
import { SHOW_AT, scrollFrame, useDeskView } from './useDeskView';
import { waitingTool } from './useWaitingTool';
import { WorktreeCard } from './WorktreeCard';
import { PerfArea } from '../perf/PerfArea';
import styles from './Canvas.module.css';

/** What the canvas has grown into a card: a node, or a worktree. One at a time. */
interface Expanded {
  kind: 'node' | 'worktree';
  id: string;
}

const NONE: ReadonlySet<string> = new Set();

/** The height of a card of a node that waits, which another card must not cover. */
const WAITING_CARD_HEIGHT = 96;

/** The box of a waiting node's shape and its card text, in plane px. */
function waitingRects({ x, y, look }: Stop): Rect[] {
  const text = {
    left: x - 16,
    top: y + 20,
    right: x - 16 + GEOMETRY.cardWidth,
    bottom: y + 20 + WAITING_CARD_HEIGHT,
  };
  return [shapeRect({ x, y, look }), text];
}

/**
 * The desk in graph mode: the world of `packLanes` in a scroll container,
 * with the zoom tools' view, the **Selection** and its **Bulk bar**, and the
 * one open card.
 */
export function Canvas() {
  const { world, status, errors, retry } = useWorld();
  const { filters } = useLoc();
  const tabs = useAppStore((s) => s.ui.tabs);
  const activeTabKey = useLoc().panel?.key ?? null;
  const { expandedNodeId, expandedWorktreeId, open, collapse } = useCard();
  const panelShown = useBody().panel;
  // The canvas **Selection**.
  const [selection, setSelection] = useState<ReadonlySet<string>>(NONE);
  // Why the last bulk run failed. It describes that run's nodes, so any selection change clears it.
  const [bulkFailure, setBulkFailure] = useState<string | null>(null);
  const clearSelection = useCallback(() => {
    setBulkFailure(null);
    setSelection(NONE);
  }, []);
  // A panel off screen shows no tab, so no node is marked as its source.
  const focused = panelShown ? focusedTaskId(world, tabs, activeTabKey) : null;

  const { packed, byId, worktreeAt } = useDeskLayout(world, filters);
  const { idPrefix } = useOwnHost();
  const link = useLinkDrag(byId, world.tasks);
  // What each node and box reads from the world, in one pass, so they need not read it.
  const { waiting, usedBy } = useMemo(() => {
    const waiting = new Map(
      packed.stops.map(({ node, look }) => [node.id, waitingTool(world, node, look)]),
    );
    const usedBy = new Map<string, string>();
    for (const { worktree } of packed.boxes) {
      const by = usedByParent(world, worktree, idPrefix);
      if (by) usedBy.set(worktree.id, by);
    }
    return { waiting, usedBy };
  }, [world, packed, idPrefix]);

  const { frameRef, frameProps, frame, showPoint } = useDeskView({
    width: packed.width,
    top: GEOMETRY.headHeight,
  });

  // A hidden node leaves the Selection, so it does not come back selected
  // when the filter shows it again.
  if (status === 'ready' && [...selection].some((id) => !byId.has(id))) {
    setSelection(new Set([...selection].filter((id) => byId.has(id))));
  }
  const selected = [...selection].flatMap((id) => byId.get(id)?.node ?? []);

  // An open offer stops its Esc before here.
  useEscape(clearSelection, selection.size > 0);

  const expanded: Expanded | null = expandedNodeId
    ? { kind: 'node', id: expandedNodeId }
    : expandedWorktreeId
      ? { kind: 'worktree', id: expandedWorktreeId }
      : null;
  // The card stays mounted through its collapse animation, then leaves.
  const [shown, setShown] = useState<Expanded | null>(null);
  if (expanded && (expanded.kind !== shown?.kind || expanded.id !== shown.id)) setShown(expanded);
  const onClosed = useCallback(() => setShown(null), []);
  // A collapsed card whose node or box is gone has nothing to draw, so it
  // plays no collapse to end on. Forget it, or it flashes when the box returns.
  if (
    !expanded &&
    shown &&
    !(shown.kind === 'node' ? byId.has(shown.id) : worktreeAt.has(shown.id))
  ) {
    setShown(null);
  }

  // A node whose expanded card does not fit the view, from a click near the
  // right edge, the attention tag or a URL, comes into view. A click on a node
  // whose card fits moves nothing.
  useEffect(() => {
    if (!expandedNodeId || !frame) return;
    const at = byId.get(expandedNodeId);
    if (!at) return;
    const { zoom } = useDeskViewStore.getState();
    const x = at.x * zoom - frame.scrollLeft;
    const y = GEOMETRY.headHeight + at.y * zoom - frame.scrollTop;
    const right = x + EXPANDED_REACH * zoom;
    if (x >= 0 && y >= 0 && right <= frame.clientWidth && y <= frame.clientHeight) return;
    // At 55 % across, a narrow frame clips the card: then the card's right edge meets the frame's.
    const fit = at.x + EXPANDED_REACH - (frame.clientWidth * (1 - SHOW_AT.x)) / zoom;
    showPoint(Math.max(at.x, fit), at.y);
    // Only on expand, and once the node draws: a later relayout must not move the view.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expandedNodeId, frame, status]);

  // A filter change lays the lanes out again, so the view goes back to the top left.
  const seenFilters = useRef(filters);
  useEffect(() => {
    if (seenFilters.current === filters) return;
    seenFilters.current = filters;
    if (frame) scrollFrame(frame, 0, 0, false);
  }, [filters, frame]);

  // A filter that hides the expanded node collapses it, so a later click
  // reopens it. A worktree that no longer draws collapses the same way.
  // Not while the world loads: nothing draws yet, so nothing has left.
  useEffect(() => {
    if (status !== 'ready') return;
    const gone =
      (expandedNodeId && !byId.has(expandedNodeId)) ||
      (expandedWorktreeId && !worktreeAt.has(expandedWorktreeId));
    if (!gone) return;
    // Replace, not push: Back must not return to a card that cannot draw.
    collapse({ replace: true });
  }, [status, expandedNodeId, expandedWorktreeId, byId, worktreeAt, collapse]);

  const onClick = (event: MouseEvent<HTMLDivElement>) => {
    const target = event.target as Element;
    // A click in a card or a control is theirs.
    if (target.closest('[role="dialog"], [data-no-pan], button, a, input, textarea, select')) {
      return;
    }
    const hit = target.closest<HTMLElement>('[data-task-id]');
    const stop = hit ? byId.get(hit.dataset.taskId ?? '') : undefined;
    // A click on the plane is a click outside the card. A Shift-click there is
    // a near miss of a node, so it keeps the Selection.
    if (!stop) {
      if (event.shiftKey) return;
      clearSelection();
      collapse();
      return;
    }
    const node = stop.node;
    if (!event.shiftKey) {
      clearSelection();
      open(cardOf(node));
      return;
    }
    // An opening node is an operation's stand-in, with nothing a bulk action can act on.
    if (node.kind === 'opening') return;
    // The open card's node is the one the user was looking at, so it joins first.
    const card = expandedNodeId ? byId.get(expandedNodeId)?.node : undefined;
    const joins = card && card.kind !== 'opening' && card.id !== node.id ? card.id : null;
    // From the latest Selection: two clicks can land before a render.
    setBulkFailure(null);
    setSelection((prev) => {
      const next = new Set(prev);
      if (next.size === 0 && joins) next.add(joins);
      if (!next.delete(node.id)) next.add(node.id);
      return next;
    });
    // The card would cover the nodes the bar acts on.
    if (expandedNodeId || expandedWorktreeId) collapse();
  };

  const onOpenWorktree = useCallback(
    (worktree: Worktree) => open({ kind: 'worktree', id: worktree.id }),
    [open],
  );

  // No nodes without lanes: the canvas waits for every table it draws from.
  if (status === 'loading') {
    return (
      <div className={styles.frame} data-testid="canvas-loading">
        Loading the world…
      </div>
    );
  }
  if (status === 'error') {
    return (
      <div className={styles.frame} role="alert" data-testid="canvas-error">
        <div>Could not load the world: {errors[0]?.message ?? 'unknown error'}</div>
        <AppButton icon={actionIcon('retry')} onClick={retry}>
          Retry
        </AppButton>
      </div>
    );
  }

  // An empty desk draws no graph: its zone columns alone would scroll sideways.
  if (packed.stops.length === 0 && packed.lanes.every((lane) => lane.closable.length === 0)) {
    return (
      <div className={styles.canvas} data-testid="canvas">
        <div className={`${styles.frame} ${styles.empty}`} data-testid="canvas-empty">
          {activeFilterCount('desk', filters, noListFilters()) > 0
            ? 'Nothing matches the filters.'
            : 'Nothing on the desk.'}
        </div>
      </div>
    );
  }

  const shownStop = shown?.kind === 'node' ? byId.get(shown.id) : undefined;
  const shownWorktree = shown?.kind === 'worktree' ? worktreeAt.get(shown.id) : undefined;
  const keep = shownStop
    ? packed.stops.filter((s) => s.look.waits && s !== shownStop).flatMap(waitingRects)
    : [];

  return (
    <div className={styles.canvas} data-testid="canvas">
      {(selected.length >= 2 || (bulkFailure && selected.length > 0)) && (
        <SelectionBar
          nodes={selected}
          failure={bulkFailure}
          // A node selected during the run stays selected.
          onDone={(done, failure) => {
            setSelection((prev) => new Set([...prev].filter((id) => !done.includes(id))));
            setBulkFailure(failure);
          }}
          onClear={clearSelection}
        />
      )}
      {/* The frame is a scroll container with its own pan; a click on it is read by the nodes. */}
      <div
        ref={frameRef}
        className={styles.view}
        data-testid="canvas-view"
        {...frameProps}
        onClick={onClick}
      >
        <DeskWorld
          packed={packed}
          expandedNodeId={expandedNodeId}
          expandedWorktreeId={expandedWorktreeId}
          selection={selection}
          focused={focused}
          waiting={waiting}
          usedBy={usedBy}
          onOpenWorktree={onOpenWorktree}
          link={link}
          byId={byId}
        >
          <PerfArea id="card">
            {shownStop && (
              <NodeCard
                key={shownStop.node.id}
                stop={shownStop}
                keep={keep}
                open={shownStop.node.id === expandedNodeId}
                onClosed={onClosed}
              />
            )}
            {shownWorktree && (
              <WorktreeCard
                key={shownWorktree.worktree.id}
                worktree={shownWorktree.worktree}
                position={shownWorktree.at}
                open={shownWorktree.worktree.id === expandedWorktreeId}
                onClosed={onClosed}
              />
            )}
          </PerfArea>
        </DeskWorld>
      </div>
    </div>
  );
}
