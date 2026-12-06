import { ZONES, type Zone } from '../protocol/progress';
import type { Worktree } from '../protocol/entities';
import type { Graph, GraphNode } from '../selectors/graph';
import { nodeLook, type NodeLook } from './nodeLook';

/**
 * The geometry of the desk graph. It copies `drawGraph` in
 * `brand/mockups/desk.js`, so the app and the mockup draw the same desk.
 */
export const GEOMETRY = {
  /** The space between two columns. */
  col: 160,
  /** The height of a row of quiet titles, and of a row that holds a card. */
  quietRow: 120,
  liveRow: 160,
  /** The columns of each zone. A row wraps at this number. */
  cols: { queued: 3, todo: 2, running: 2, built: 2, done: 2 } as Record<Zone, number>,
  /** The width of a card, and of a quiet title. */
  cardWidth: 140,
  quietWidth: 128,
  /** The height of the zone heads above the plane. */
  headHeight: 32,
} as const;

/** The number of lane colours. The sixth project starts again, with a dashed line. */
const LANE_COLOURS = 5;

/** The look of a lane: its colour, from its place among all the projects. */
export interface LaneColour {
  /** `--lane-1` to `--lane-5`. */
  colour: string;
  dashed: boolean;
  /** The name sits inside the lane block on Lamp and Spray only. */
  labelOnColour: boolean;
}

/** The colour of the project at `index` among all the projects. A filter does not change it. */
export function laneColour(index: number): LaneColour {
  const place = index % LANE_COLOURS;
  return {
    colour: `var(--lane-${place + 1})`,
    dashed: index >= LANE_COLOURS,
    labelOnColour: place === 1 || place === 4,
  };
}

/** Why a worktree in the "Can close" row can close. */
export function closeReason(worktree: Worktree): string {
  if (worktree.prState === 'merged' && worktree.prNumber) return `#${worktree.prNumber} merged`;
  if (!worktree.branch) return 'detached';
  return 'no task';
}

/** A worktree that holds no node, or only done nodes: one chip in the "Can close" row. */
export interface Closable {
  worktree: Worktree;
  reason: string;
}

/** One project: its nodes on the desk, its closable worktrees and its colour. */
export interface DeskLane extends LaneColour {
  id: string;
  label: string;
  warnings: string[];
  /** The drawn nodes, each with its look, in the graph's order. */
  nodes: { node: GraphNode; look: NodeLook }[];
  closable: Closable[];
}

/**
 * The lanes of the desk, one per project with a node or a worktree. A worktree
 * that holds only done nodes can close, so its done nodes are not drawn.
 * `projectOrder` lists every project id: the place of a project in it gives its colour.
 */
export function deskLanes(graph: Graph, projectOrder: readonly string[]): DeskLane[] {
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  const unknown = graph.groups.map((g) => g.id).filter((id) => !projectOrder.includes(id));
  const order = [...projectOrder, ...unknown];
  return graph.groups.map((group) => {
    const nodes = group.nodeIds.flatMap((id) => {
      const node = byId.get(id);
      return node ? [{ node, look: nodeLook(node) }] : [];
    });
    const done = new Map<Worktree, boolean>();
    for (const { node, look } of nodes) {
      if (!node.worktree) continue;
      done.set(node.worktree, (done.get(node.worktree) ?? true) && look.mark === 'done');
    }
    const closing = [
      ...[...done].filter(([w, all]) => all && !w.isClosed && w.nato !== '_main').map(([w]) => w),
      ...group.emptyWorktrees,
    ].sort((a, b) => a.nato.localeCompare(b.nato));
    const closeSet = new Set(closing);
    return {
      id: group.id,
      label: group.label,
      warnings: group.warnings,
      ...laneColour(order.indexOf(group.id)),
      nodes: nodes.filter(({ node }) => !(node.worktree && closeSet.has(node.worktree))),
      closable: closing.map((worktree) => ({ worktree, reason: closeReason(worktree) })),
    };
  });
}

/** A node at its place: the centre of its shape. */
export interface Stop {
  node: GraphNode;
  look: NodeLook;
  x: number;
  y: number;
  /** A free agent sits on no line. */
  free: boolean;
}

/** One dashed worktree box, round a run of nodes of one worktree in one row. */
export interface Box {
  worktree: Worktree;
  x: number;
  y: number;
  width: number;
  height: number;
  /** The run holds a built node, so the label shows the PR. */
  built: boolean;
}

export interface PackedLane extends DeskLane {
  /** The y of the lane line. The lane head sits 62 px above it. */
  y: number;
  /** The SVG path of the lane line, its turns and its branch rows. */
  path: string;
  /** The top of the "Can close" row, or null with no closable worktree. */
  closeRowY: number | null;
}

export interface ZoneColumn {
  zone: Zone;
  x: number;
  width: number;
  /** The nodes the zone draws, over all the lanes. */
  count: number;
}

export interface Packed {
  width: number;
  height: number;
  zones: ZoneColumn[];
  lanes: PackedLane[];
  stops: Stop[];
  boxes: Box[];
}

/** The ranks of the running zone: attention, then unanswered, then working. */
export function rank({ look }: { look: NodeLook }): number {
  if (look.waits === 'attention') return 0;
  if (look.waits === 'unanswered') return 1;
  if (look.mark === 'working') return 2;
  return 3;
}

/** The nodes of one worktree side by side, at the place of the first of them. */
function groupByWorktree<T extends { node: GraphNode }>(list: T[]): T[] {
  const runs = new Map<Worktree | T, T[]>();
  for (const item of list) {
    const key = item.node.worktree ?? item;
    const run = runs.get(key);
    if (run) run.push(item);
    else runs.set(key, [item]);
  }
  return [...runs.values()].flat();
}

/** Packs a zone's list in rows. The nodes of one worktree stay in one row when they fit. */
function packRows<T extends { node: GraphNode }>(list: T[], cols: number): T[][] {
  const rows: T[][] = [[]];
  list.forEach((item, i) => {
    const w = item.node.worktree;
    let run = 1;
    while (w && list[i + run]?.node.worktree === w) run += 1;
    const startsGroup = i === 0 || !w || list[i - 1]!.node.worktree !== w;
    const row = rows.at(-1)!;
    if (row.length === cols || (startsGroup && run <= cols && row.length + run > cols)) {
      rows.push([]);
    }
    rows.at(-1)!.push(item);
  });
  if (list.length === 0) rows.pop();
  return rows;
}

/**
 * Gives each node, lane line, worktree box and "Can close" row of the desk
 * graph its place. Each project is one lane line across every zone. The first
 * row of a zone is on the line; each next row branches back from a 45° turn
 * at the end of the zone, and fills from the right.
 */
export function packLanes(graph: Graph, projectOrder: readonly string[]): Packed {
  const G = GEOMETRY;
  const at = {} as Record<
    Zone,
    { x: number; cols: number; width: number; first: number; turn: number }
  >;
  let x = 40;
  for (const zone of ZONES) {
    const cols = G.cols[zone];
    const width = cols * G.col + 100;
    const first = x + 40;
    at[zone] = { x, cols, width, first, turn: first + (cols - 1) * G.col + 152 };
    x += width;
  }
  // The first zone starts after the left margin of the canvas.
  at.queued.width += 40;
  const width = x + 40;
  const stops: Stop[] = [];
  const boxes: Box[] = [];
  const lanes: PackedLane[] = [];
  const counts = Object.fromEntries(ZONES.map((z) => [z, 0])) as Record<Zone, number>;
  let top = 0;

  for (const lane of deskLanes(graph, projectOrder)) {
    const y0 = Math.ceil((top + 76) / 40) * 40;
    let path = `M52 ${y0}H${width - 40}`;
    let bottom = y0 + 62;

    for (const zone of ZONES) {
      const z = at[zone];
      const inZone = lane.nodes.filter(({ look }) => look.zone === zone);
      counts[zone] += inZone.length;
      let list = inZone.filter(({ node }) => node.kind !== 'freeAgent');
      if (zone === 'running') list = [...list].sort((a, b) => rank(a) - rank(b));
      list = groupByWorktree(list);
      const rows = packRows(list, z.cols);

      let y = y0;
      rows.forEach((row, r) => {
        const live = row.some(({ look }) => look.prominence === 'card');
        // The trunk row runs left to right. A branch row runs back from the turn.
        const xOf = (i: number) => z.first + (r === 0 ? i : z.cols - 1 - i) * G.col;
        row.forEach((item, i) => stops.push({ ...item, x: xOf(i), y, free: false }));
        for (let i = 0; i < row.length; i += 1) {
          const worktree = row[i]!.node.worktree;
          if (!worktree) continue;
          let end = i;
          while (row[end + 1]?.node.worktree === worktree) end += 1;
          const left = Math.min(xOf(i), xOf(end)) - 24;
          boxes.push({
            worktree,
            x: left,
            y: y - 32,
            width: Math.abs(xOf(end) - xOf(i)) + 152,
            height: live ? 150 : 96,
            built: row.slice(i, end + 1).some(({ look }) => look.built),
          });
          i = end;
        }
        if (r > 0) path += `M${z.turn + 40} ${y - 40}L${z.turn} ${y}H${xOf(row.length - 1)}`;
        bottom = Math.max(bottom, y + (live ? 118 : 64));
        if (r === rows.length - 1 && r > 0) {
          path += `M${z.turn} ${y0}L${z.turn + 40} ${y0 + 40}V${y - 40}`;
        }
        y += live ? G.liveRow : G.quietRow;
      });

      // A free agent is on no line: it sits below the rows of its zone.
      inZone
        .filter(({ node }) => node.kind === 'freeAgent')
        .forEach((item, i) => {
          stops.push({ ...item, x: z.first + i * G.col, y, free: true });
          bottom = Math.max(bottom, y + 118);
        });
    }

    bottom += 14;
    let closeRowY: number | null = null;
    if (lane.closable.length) {
      closeRowY = bottom;
      bottom += 32;
    }
    lanes.push({ ...lane, y: y0, path, closeRowY });
    top = bottom;
  }

  return {
    width,
    height: top + 60,
    zones: ZONES.map((zone) => ({
      zone,
      x: zone === 'queued' ? 0 : at[zone].x,
      width: at[zone].width,
      count: counts[zone],
    })),
    lanes,
    stops,
    boxes,
  };
}
