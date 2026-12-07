import type { ReactNode } from 'react';
import { useOwnHost } from '../api/host';
import { useWorld } from '../api/useWorld';
import { useUnitOperation } from '../console/useConsole';
import type { Worktree } from '../protocol/entities';
import { worktreePr } from '../selectors/cardPr';
import { attentionNodes } from '../selectors/attention';
import { boxWords, endedBadly } from '../selectors/operations';
import { usedByParent, worktreeName } from '../selectors/worktrees';
import { PrRef } from '../ui/meta/PrRef';
import { WorktreeChip } from '../ui/meta/WorktreeChip';
import { ProjectWarningMark } from '../ui/ProjectWarningMark';
import { LaneHead } from './LaneHead';
import { type Box, type Closable, type Packed, type PackedLane } from './lanes';
import { EXPANDED_REACH } from './NodeCard';
import { TaskNode } from './TaskNode';
import { ZoneHeads } from './ZoneHeads';
import styles from './DeskWorld.module.css';

/**
 * The world of the desk graph, as `packLanes` places it. One SVG holds the
 * zone rules, the worktree boxes, the train lines, the trunks with their Loose
 * rows, and the thin follows links. A row passes over a branch with a gap. Placed
 * elements over it hold the nodes, the lane heads, the box labels and the
 * "Can close" rows. `children` is the expanded
 * card, in plane px, so it pans and zooms with the world.
 */
export function DeskWorld({
  packed,
  zoom,
  expandedNodeId,
  expandedWorktreeId,
  selection,
  focused,
  onOpenWorktree,
  children,
}: {
  packed: Packed;
  zoom: number;
  expandedNodeId: string | null;
  expandedWorktreeId: string | null;
  selection: ReadonlySet<string>;
  /** The node that is the source of the panel's open tab. */
  focused: string | null;
  onOpenWorktree: (worktree: Worktree) => void;
  children?: ReactNode;
}) {
  const { width, height } = packed;
  const boxed = new Set<string>();
  for (const stop of packed.stops) {
    if (packed.boxes.some((b) => inBox(b, stop.x, stop.y))) boxed.add(stop.node.id);
  }
  // The node the attention tag goes to first has the one Seal action of the view.
  const firstAttention = attentionNodes(packed.stops.map((s) => s.node))[0]?.id;
  // The world leaves room right of the last node for its expanded card.
  const reach = Math.max(width, ...packed.stops.map((s) => s.x + EXPANDED_REACH));
  return (
    <div className={styles.world} style={{ width: reach, zoom }} data-testid="desk-world">
      <ZoneHeads zones={packed.zones} />
      <div className={styles.plane} style={{ height }}>
        <svg className={styles.svg} width={width} height={height} aria-hidden="true">
          {packed.zones.slice(1).map((z) => (
            <line key={z.zone} className={styles.zoneRule} x1={z.x} x2={z.x} y2={height} />
          ))}
          {packed.boxes.map((b) => (
            <rect
              key={`${b.worktree.id}:${b.x}:${b.y}`}
              className={styles.box}
              x={b.x}
              y={b.y}
              width={b.width}
              height={b.height}
              rx={8}
            />
          ))}
          {packed.lanes.map((lane) =>
            lane.trunk ? (
              <path
                key={lane.id}
                className={styles.lane}
                data-dashed={lane.dashed || undefined}
                style={{ stroke: lane.colour }}
                d={lane.trunk.path}
              />
            ) : null,
          )}
          {packed.lanes.flatMap((lane) =>
            lane.lines.map((line) => (
              <g key={line.id} data-testid="train-line">
                {line.segments.map((s) => (
                  <path
                    key={`${s.colour}:${s.dashed}`}
                    className={styles.lane}
                    data-dashed={s.dashed || undefined}
                    style={{ stroke: s.colour }}
                    d={s.d}
                  />
                ))}
                {line.gaps.map((s) => (
                  <g key={`${s.colour}:${s.dashed}`}>
                    <path className={styles.gap} d={s.d} />
                    <path
                      className={styles.over}
                      data-dashed={s.dashed || undefined}
                      style={{ stroke: s.colour }}
                      d={s.d}
                    />
                  </g>
                ))}
              </g>
            )),
          )}
          {packed.links.map((link) => (
            <path
              key={link.id}
              className={styles.link}
              style={{ stroke: link.colour }}
              d={link.path}
            />
          ))}
        </svg>
        {packed.lanes.map((lane) => (
          <LaneLabels key={lane.id} lane={lane} width={width} onOpen={onOpenWorktree} />
        ))}
        {packed.boxes.map((b) => (
          <BoxLabel
            key={`${b.worktree.id}:${b.x}:${b.y}`}
            box={b}
            expanded={b.worktree.id === expandedWorktreeId}
            onOpen={onOpenWorktree}
          />
        ))}
        {packed.stops.map((stop) => (
          <TaskNode
            key={stop.node.id}
            node={stop.node}
            look={stop.look}
            x={stop.x}
            y={stop.y}
            boxed={boxed.has(stop.node.id)}
            expanded={stop.node.id === expandedNodeId}
            selected={selection.has(stop.node.id)}
            focused={stop.node.id === focused}
            primary={stop.node.id === firstAttention}
            foreign={stop.foreign}
          />
        ))}
        {children}
      </div>
    </div>
  );
}

const inBox = (b: Box, x: number, y: number) =>
  x >= b.x && x <= b.x + b.width && y >= b.y && y <= b.y + b.height;

/** The head of a lane, above its train lines and its trunk, and the "Can close" row below it. */
function LaneLabels({
  lane,
  width,
  onOpen,
}: {
  lane: PackedLane;
  width: number;
  onOpen: (worktree: Worktree) => void;
}) {
  return (
    <>
      <div
        className={styles.laneHead}
        style={{ left: 40, top: lane.y }}
        role="group"
        aria-label={lane.label}
        data-testid="lane"
        data-lane={lane.id}
      >
        <LaneHead lane={lane} />
        <ProjectWarningMark warnings={lane.warnings} />
      </div>
      {lane.closeRowY !== null && (
        <div
          className={styles.closeRow}
          style={{ left: 56, top: lane.closeRowY, width: width - 120 }}
          role="group"
          aria-label={`Can close, ${lane.label}`}
        >
          <span className={styles.closeLead}>Can close</span>
          {lane.closable.map((c) => (
            <CloseChip key={c.worktree.id} closable={c} onOpen={onOpen} />
          ))}
        </div>
      )}
    </>
  );
}

/** One worktree of the "Can close" row: its chip and why it can close. It opens the Worktree card. */
function CloseChip({
  closable: { worktree, reason },
  onOpen,
}: {
  closable: Closable;
  onOpen: (worktree: Worktree) => void;
}) {
  const { idPrefix } = useOwnHost();
  return (
    <button
      type="button"
      className={`bareButton ${styles.closeItem}`}
      data-testid="worktree-box"
      data-worktree-id={worktree.id}
      data-empty="true"
      title={worktree.branch || undefined}
      onClick={(e) => {
        e.stopPropagation();
        onOpen(worktree);
      }}
    >
      <WorktreeChip name={worktreeName(worktree, idPrefix)} />
      {reason}
    </button>
  );
}

/**
 * The label of a **Worktree box**: the worktree, and its PR when the box holds
 * a built node. It also names an operation on the worktree, and the **Parent
 * server** whose agent works in it. It opens the **Worktree card**.
 */
function BoxLabel({
  box,
  expanded,
  onOpen,
}: {
  box: Box;
  expanded: boolean;
  onOpen: (worktree: Worktree) => void;
}) {
  const { worktree } = box;
  const { world } = useWorld();
  const { idPrefix } = useOwnHost();
  const op = useUnitOperation({ worktreeId: worktree.id });
  const usedBy = usedByParent(world, worktree, idPrefix);
  const pr = box.built ? worktreePr(worktree) : undefined;
  return (
    <div
      className={styles.boxLabel}
      style={{ left: box.x + 8, top: box.y + 2, maxWidth: box.width - 16 }}
      data-testid="worktree-box"
      data-worktree-id={worktree.id}
      data-empty="false"
      data-operation={op?.state}
    >
      <button
        type="button"
        className={`bareButton ${styles.boxName} nowrap`}
        title={worktree.branch || undefined}
        aria-expanded={expanded}
        onClick={(e) => {
          e.stopPropagation();
          onOpen(worktree);
        }}
      >
        {worktreeName(worktree, idPrefix)}
      </button>
      {pr && <PrRef pr={pr} />}
      {op && (
        <span className="truncate" data-ended={endedBadly(op) || undefined}>
          {boxWords(op)}
        </span>
      )}
      {usedBy && <span className="truncate">{`in use by ${usedBy}`}</span>}
    </div>
  );
}
