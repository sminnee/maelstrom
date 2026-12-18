import { memo, useMemo, type CSSProperties, type ReactNode } from 'react';
import { useOwnHost } from '../api/host';
import { useUnitOperation } from '../console/useConsole';
import type { Worktree } from '../protocol/entities';
import { worktreePr } from '../selectors/cardPr';
import { attentionNodes } from '../selectors/attention';
import { boxWords, endedBadly } from '../selectors/operations';
import { worktreeHost } from '../selectors/worktrees';
import { PrRef } from '../ui/meta/PrRef';
import { ProjectWarningMark } from '../ui/ProjectWarningMark';
import { LaneHead } from './LaneHead';
import { CloseChip } from './CloseChip';
import {
  type Box,
  type Packed,
  type PackedLane,
  type Stop,
  type ThinLink,
  type ZoneColumn,
} from './lanes';
import { LinkCuts } from './LinkCuts';
import { LinkDraft } from './LinkDraft';
import { EXPANDED_REACH } from './NodeCard';
import type { ToolId } from './stageTools';
import { TaskNode } from './TaskNode';
import { LinkHandleContext, type LinkDrag } from './useLinkDrag';
import { ZoneHeads } from './ZoneHeads';
import styles from './DeskWorld.module.css';

/**
 * The world of the desk graph, as `packLanes` places it: `DeskLines`, and over it the placed
 * elements that hold the nodes, the lane heads, the box labels and the "Can close" rows.
 * `children` is the expanded card, in plane px, so it pans and zooms with the world.
 *
 * The world scales with `--desk-zoom`, which `useDeskView` sets on the frame.
 */
export function DeskWorld({
  packed,
  expandedNodeId,
  expandedWorktreeId,
  selection,
  focused,
  waiting,
  usedBy,
  onOpenWorktree,
  link,
  byId,
  children,
}: {
  packed: Packed;
  expandedNodeId: string | null;
  expandedWorktreeId: string | null;
  selection: ReadonlySet<string>;
  /** The node that is the source of the panel's open tab. */
  focused: string | null;
  /** Each node's first **Stage tool**, by node id, when the next move is the user's. */
  waiting: ReadonlyMap<string, ToolId | null>;
  /** The **Parent server** whose agent works in each worktree, by worktree id. */
  usedBy: ReadonlyMap<string, string>;
  onOpenWorktree: (worktree: Worktree) => void;
  /** The **Link drag** of the desk: its handles, its draft line and its state. */
  link: LinkDrag;
  /** Each drawn node's stop, by node id: a **Link cut** reads the follower's task from it. */
  byId: ReadonlyMap<string, Stop>;
  children?: ReactNode;
}) {
  const { width, height } = packed;
  const { boxed, firstAttention, reach } = useMemo(() => {
    const boxed = new Set<string>();
    for (const stop of packed.stops) {
      if (packed.boxes.some((b) => inBox(b, stop.x, stop.y))) boxed.add(stop.node.id);
    }
    return {
      boxed,
      // The node the attention tag goes to first has the one Seal action of the view.
      firstAttention: attentionNodes(packed.stops.map((s) => s.node))[0]?.id,
      // The world leaves room right of the last node for its expanded card.
      reach: Math.max(packed.width, ...packed.stops.map((s) => s.x + EXPANDED_REACH)),
    };
  }, [packed]);
  return (
    <div
      className={styles.sizer}
      style={{ '--reach': `${reach}px`, '--plane-height': `${height}px` } as CSSProperties}
    >
      <ZoneHeads zones={packed.zones} />
      <div className={styles.scaled}>
        <div
          className={styles.world}
          data-testid="desk-world"
          data-linking={link.linking || undefined}
        >
          <div className={styles.plane} style={{ height }} data-desk-plane>
            <DeskLines
              width={width}
              height={height}
              zones={packed.zones}
              boxes={packed.boxes}
              lanes={packed.lanes}
              links={packed.links}
            />
            <LinkCuts cuts={packed.cuts} byId={byId} width={width} height={height} />
            {packed.lanes.map((lane) => (
              <LaneLabels key={lane.id} lane={lane} width={width} onOpen={onOpenWorktree} />
            ))}
            {packed.boxes.map((b) => (
              <BoxLabel
                key={`${b.worktree.id}:${b.x}:${b.y}`}
                box={b}
                expanded={b.worktree.id === expandedWorktreeId}
                usedBy={usedBy.get(b.worktree.id) ?? ''}
                onOpen={onOpenWorktree}
              />
            ))}
            <LinkHandleContext value={link.onHandleDown}>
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
                  waiting={waiting.get(stop.node.id) ?? null}
                />
              ))}
            </LinkHandleContext>
            <LinkDraft store={link.draft} />
            {children}
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * The one SVG of the world: the zone rules, the worktree boxes, the trunks with their Loose
 * rows, the train lines and the thin follows links. A row passes over a branch with a gap.
 */
const DeskLines = memo(function DeskLines({
  width,
  height,
  zones,
  boxes,
  lanes,
  links,
}: {
  width: number;
  height: number;
  zones: ZoneColumn[];
  boxes: Box[];
  lanes: PackedLane[];
  links: ThinLink[];
}) {
  return (
    <svg className={styles.svg} width={width} height={height} aria-hidden="true">
      {zones.slice(1).map((z) => (
        <line key={z.zone} className={styles.zoneRule} x1={z.x} x2={z.x} y2={height} />
      ))}
      {boxes.map((b) => (
        <rect
          key={`${b.worktree.id}:${b.x}:${b.y}`}
          className={styles.box}
          x={b.x}
          y={b.y}
          width={b.width}
          height={b.height}
        />
      ))}
      {lanes.map((lane) =>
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
      {lanes.flatMap((lane) =>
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
      {links.map((link) => (
        <path key={link.id} className={styles.link} style={{ stroke: link.colour }} d={link.path} />
      ))}
    </svg>
  );
});

const inBox = (b: Box, x: number, y: number) =>
  x >= b.x && x <= b.x + b.width && y >= b.y && y <= b.y + b.height;

/** The head of a lane, above its train lines and its trunk, and the "Can close" row below it. */
const LaneLabels = memo(function LaneLabels({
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
            <CloseChip
              key={c.worktree.id}
              worktree={c.worktree}
              reason={c.reason}
              box
              onOpen={onOpen}
            />
          ))}
        </div>
      )}
    </>
  );
});

/**
 * The label of a **Worktree box**: the worktree, and its PR when the box holds
 * a built node. It also names an operation on the worktree, and the **Parent
 * server** whose agent works in it. It opens the **Worktree card**.
 */
const BoxLabel = memo(function BoxLabel({
  box,
  expanded,
  usedBy,
  onOpen,
}: {
  box: Box;
  expanded: boolean;
  /** The **Parent server** whose agent works in the worktree, or `''`. */
  usedBy: string;
  onOpen: (worktree: Worktree) => void;
}) {
  const { worktree } = box;
  const { idPrefix } = useOwnHost();
  const op = useUnitOperation({ worktreeId: worktree.id });
  const pr = box.built ? worktreePr(worktree) : undefined;
  const host = worktreeHost(worktree, idPrefix);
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
        {host && <span className={styles.host}>{`${host} / `}</span>}
        {worktree.nato}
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
});
