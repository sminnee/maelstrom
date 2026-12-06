import { ZONES, zoneRecord, type Zone } from '../protocol/progress';
import { buildEnded, type Worktree } from '../protocol/entities';
import type { Graph, GraphNode } from '../selectors/graph';
import { assignColumns } from './columns';
import { packFollowsRows, rowNodes } from './followsRows';
import { nodeLook, type NodeLook } from './nodeLook';
import { reduceEdges } from './reduce';

/** The geometry of the desk graph. */
export const GEOMETRY = {
  /** The space between two columns. */
  col: 160,
  /** The height of a row of quiet titles, and of a row that holds a card. */
  quietRow: 120,
  liveRow: 160,
  /** From the lane line down to the first row. The lane line holds no node. */
  firstRow: 80,
  /** From the line of a Loose row down to its nodes. */
  looseDrop: 24,
  /** How far the box of a Loose row rises, so its label sits above the line of the row. */
  looseBoxLift: 20,
  /** The height of a Loose row that holds a card: the box of the next row needs the room. */
  looseLiveRow: 200,
  /** The least columns of each zone. A long Follows row or many Loose nodes add columns. */
  cols: { queued: 3, todo: 2, running: 2, built: 2, done: 2 } as Record<Zone, number>,
  /** The least columns of a zone where one lane has more Loose nodes than `above`. */
  looseSteps: [
    { above: 30, cols: 4 },
    { above: 12, cols: 3 },
  ],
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
  /** The SVG path of the lane line, its risers, its Follows rows and its Loose rows. */
  path: string;
  /** The SVG path of each piece of a row that passes over a riser or a branch. */
  gaps: string;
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

/** One **Follows link** that no row and no branch shows: a thin line between the two nodes. */
export interface ThinLink {
  id: string;
  path: string;
  /** The lane colour of the follower. */
  colour: string;
}

export interface Packed {
  width: number;
  height: number;
  zones: ZoneColumn[];
  lanes: PackedLane[];
  stops: Stop[];
  boxes: Box[];
  links: ThinLink[];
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

type Item = DeskLane['nodes'][number];

/** One lane before it has a place: its tasks in pack order, and its follows links. */
interface LanePlan {
  lane: DeskLane;
  /** The task nodes, zone by zone. Running is in the order of `rank`. */
  tasks: Item[];
  free: Item[];
  /** The drawn nodes of this lane that a node follows, after `reduceEdges`. */
  follows: Map<string, string[]>;
  /** The depth of each task in its zone, along the follows links of that zone. */
  depth: Map<string, number>;
  /** The longest run of linked tasks in each zone. */
  runs: Record<Zone, number>;
  /** The nodes that a Follows row or a branch holds. Each other task is a Loose node. */
  linked: Set<string>;
}

function planLane(lane: DeskLane, followsOf: ReadonlyMap<string, string[]>): LanePlan {
  const all = lane.nodes.filter(({ node }) => node.kind !== 'freeAgent');
  const tasks = ZONES.flatMap((zone) => {
    const list = all.filter(({ look }) => look.zone === zone);
    return zone === 'running' ? list.sort((a, b) => rank(a) - rank(b)) : list;
  });
  const zoneOf = new Map(tasks.map(({ node, look }) => [node.id, ZONES.indexOf(look.zone)]));
  const follows = new Map<string, string[]>();
  for (const { node } of tasks) {
    follows.set(
      node.id,
      (followsOf.get(node.id) ?? []).filter((id) => zoneOf.has(id)),
    );
  }
  const columns = assignColumns(
    tasks.map(({ node, look }) => ({
      id: node.id,
      zone: look.zone,
      follows: follows.get(node.id)!,
    })),
  );
  const depth = new Map([...columns.byId].map(([id, at]) => [id, at.column]));
  // The zones have no width yet. The order of the columns is enough to say who shares a row.
  const linked = rowNodes(
    tasks.map(({ node }) => ({
      id: node.id,
      column: zoneOf.get(node.id)! * tasks.length - depth.get(node.id)!,
      follows: follows.get(node.id)!,
    })),
  );
  return {
    lane,
    tasks,
    free: lane.nodes.filter(({ node }) => node.kind === 'freeAgent'),
    follows,
    depth,
    runs: columns.widths,
    linked,
  };
}

/** The least columns of a zone that holds `count` Loose nodes in one lane. */
const looseCols = (count: number) =>
  GEOMETRY.looseSteps.find((step) => count > step.above)?.cols ?? 0;

/** A thin link between two stops: a 45° turn at each end. */
function thinPath(from: { x: number; y: number }, to: { x: number; y: number }): string {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const turn = Math.min(Math.abs(dx), Math.abs(dy)) / 2;
  const sx = Math.sign(dx) * turn;
  const sy = Math.sign(dy) * turn;
  const mid = Math.abs(dx) >= Math.abs(dy) ? `H${to.x - sx}` : `V${to.y - sy}`;
  return `M${from.x} ${from.y}L${from.x + sx} ${from.y + sy}${mid}L${to.x} ${to.y}`;
}

/**
 * Gives each node, lane line, worktree box, "Can close" row and thin
 * **Follows link** of the desk graph its place. The lane line holds no node.
 * The row terms are those of `CONTEXT.md`.
 */
export function packLanes(graph: Graph, projectOrder: readonly string[]): Packed {
  const G = GEOMETRY;
  const desk = deskLanes(graph, projectOrder);
  const laneOf = new Map(desk.flatMap((lane) => lane.nodes.map(({ node }) => [node.id, lane])));
  const edges = reduceEdges(
    graph.edges.filter((e) => laneOf.has(e.source) && laneOf.has(e.target)),
    graph.nodes.map((n) => ({ id: n.id, buildEnded: buildEnded(n.task) })),
  );
  const followsOf = new Map<string, string[]>();
  for (const edge of edges) {
    followsOf.set(edge.target, [...(followsOf.get(edge.target) ?? []), edge.source]);
  }
  const plans = desk.map((lane) => planLane(lane, followsOf));
  const looseOf = (plan: LanePlan, zone: Zone) =>
    plan.tasks.filter(({ node, look }) => look.zone === zone && !plan.linked.has(node.id));

  const at = {} as Record<
    Zone,
    { x: number; cols: number; width: number; first: number; turn: number; offset: number }
  >;
  let x = 40;
  let offset = 0;
  for (const zone of ZONES) {
    const cols = Math.max(
      G.cols[zone],
      ...plans.map((plan) => plan.runs[zone]),
      ...plans.map((plan) => looseCols(looseOf(plan, zone).length)),
    );
    const width = cols * G.col + 100;
    const first = x + 40;
    at[zone] = { x, cols, width, first, turn: first + (cols - 1) * G.col + 152, offset };
    x += width;
    offset += cols;
  }
  // The first zone starts after the left margin of the canvas.
  at.queued.width += 40;
  const width = x + 40;
  const stops: Stop[] = [];
  const boxes: Box[] = [];
  const lanes: PackedLane[] = [];
  const links: ThinLink[] = [];
  const placeOf = new Map<string, { x: number; y: number }>();
  const counts = zoneRecord(() => 0);
  let top = 0;

  /** One box round each run of one worktree, side by side in one zone. `row` is left to right. */
  const boxRuns = (row: (Item & { x: number })[], y: number, lift: number) => {
    for (let i = 0; i < row.length; i += 1) {
      const { node, look } = row[i]!;
      if (!node.worktree) continue;
      let end = i;
      while (
        row[end + 1]?.node.worktree === node.worktree &&
        row[end + 1]!.look.zone === look.zone &&
        row[end + 1]!.x - row[end]!.x === G.col
      ) {
        end += 1;
      }
      const run = row.slice(i, end + 1);
      const live = run.some((item) => item.look.prominence === 'card');
      boxes.push({
        worktree: node.worktree,
        x: row[i]!.x - 24,
        y: y - 32 - lift,
        width: row[end]!.x - row[i]!.x + 152,
        height: (live ? 150 : 96) + lift,
        built: run.some((item) => item.look.built),
      });
      i = end;
    }
  };

  for (const plan of plans) {
    const { lane } = plan;
    const y0 = Math.ceil((top + 76) / 40) * 40;
    let bottom = y0 + 62;
    let rowsPath = '';
    /** The pieces of the lane's lines that can cross: each level line, and each riser or branch. */
    const levels: { y: number; from: number; to: number }[] = [];
    const uprights: { x: number; from: number; to: number }[] = [];
    /** The y that the riser of each zone comes down to. */
    const riser = new Map<Zone, number>();
    const itemOf = new Map(plan.tasks.map((item) => [item.node.id, item]));
    const columnOf = (id: string) => {
      const z = at[itemOf.get(id)!.look.zone];
      return z.offset + z.cols - 1 - (plan.depth.get(id) ?? 0);
    };
    const put = (item: Item, px: number, py: number, free = false) => {
      stops.push({ ...item, x: px, y: py, free });
      placeOf.set(item.node.id, { x: px, y: py });
      const live = item.look.prominence === 'card';
      bottom = Math.max(bottom, py + (live || free ? 118 : 64));
    };

    const packed = packFollowsRows(
      plan.tasks.map(({ node, look }) => ({
        id: node.id,
        column: columnOf(node.id),
        zoneEnd: at[look.zone].offset + at[look.zone].cols - 1,
        follows: plan.follows.get(node.id)!,
      })),
    );
    // The rows of a lane are shared across its zones, so a row is as high as its highest node.
    const rowY: number[] = [y0 + G.firstRow];
    const rowCount = Math.max(0, ...packed.rows.map((r) => r.row + 1));
    for (let r = 0; r < rowCount; r += 1) {
      const live = packed.rows.some(
        (row) => row.row === r && row.ids.some((id) => itemOf.get(id)!.look.prominence === 'card'),
      );
      rowY.push(rowY[r]! + (live ? G.liveRow : G.quietRow));
    }
    /** The lowest Follows row that reserves a column of each zone. */
    const lowest = new Map<Zone, number>();
    for (const row of packed.rows) {
      const y = rowY[row.row]!;
      // Left to right.
      const items = [...row.ids].reverse().map((id) => {
        const item = itemOf.get(id)!;
        const z = at[item.look.zone];
        return { ...item, x: z.first + (columnOf(id) - z.offset) * G.col };
      });
      for (const item of items) put(item, item.x, y);
      boxRuns(items, y, 0);
      const tail = items[0]!;
      const head = items.at(-1)!;
      if (row.joins === null) {
        const z = at[head.look.zone];
        rowsPath += `M${z.turn + 40} ${y - 40}L${z.turn} ${y}H${tail.x}`;
        riser.set(head.look.zone, Math.max(riser.get(head.look.zone) ?? 0, y - 40));
        levels.push({ y, from: tail.x, to: z.turn });
      } else {
        const joined = placeOf.get(row.joins)!;
        rowsPath += `M${tail.x} ${y}H${joined.x - 56}L${joined.x - 28} ${y - 28}V${joined.y + 28}L${joined.x} ${joined.y}`;
        levels.push({ y, from: tail.x, to: joined.x - 56 });
        uprights.push({ x: joined.x - 28, from: joined.y + 28, to: y - 28 });
      }
      for (const zone of ZONES) {
        const z = at[zone];
        if (row.from <= z.offset + z.cols - 1 && row.to >= z.offset) {
          lowest.set(zone, Math.max(lowest.get(zone) ?? 0, row.row));
        }
      }
    }
    const inRow = new Set(packed.rows.flatMap((row) => row.ids));

    for (const zone of ZONES) {
      const z = at[zone];
      counts[zone] += lane.nodes.filter(({ look }) => look.zone === zone).length;
      const loose = plan.tasks.filter(
        ({ node, look }) => look.zone === zone && !inRow.has(node.id),
      );
      const low = lowest.get(zone);
      let y = low === undefined ? rowY[0]! : rowY[low + 1]!;
      for (const row of packRows(groupByWorktree(loose), z.cols)) {
        const live = row.some(({ look }) => look.prominence === 'card');
        const line = y - G.looseDrop;
        // A Loose row fills from the right, from its turn at the end of the zone.
        const items = row.map((item, i) => ({ ...item, x: z.first + (z.cols - 1 - i) * G.col }));
        for (const item of items) put(item, item.x, y);
        // The box holds the line, so its label sits above the line.
        boxRuns([...items].reverse(), y, G.looseBoxLift);
        rowsPath += `M${z.turn + 40} ${y - 40}L${z.turn + 40 - 16} ${line}H${items.at(-1)!.x}`;
        for (const item of items) rowsPath += `M${item.x} ${line}V${y}`;
        riser.set(zone, Math.max(riser.get(zone) ?? 0, y - 40));
        y += live ? G.looseLiveRow : G.quietRow;
      }
      // A free agent is on no line: it sits below the rows of its zone.
      plan.free
        .filter(({ look }) => look.zone === zone)
        .forEach((item, i) => put(item, z.first + i * G.col, y, true));
    }

    let path = `M52 ${y0}H${width - 40}`;
    for (const [zone, to] of riser) {
      const z = at[zone];
      path += `M${z.turn} ${y0}L${z.turn + 40} ${y0 + 40}V${to}`;
      uprights.push({ x: z.turn + 40, from: y0 + 40, to });
    }
    let gaps = '';
    for (const level of levels) {
      for (const up of uprights) {
        const crosses =
          level.from < up.x && up.x < level.to && up.from < level.y && level.y < up.to;
        if (crosses) gaps += `M${up.x - 12} ${level.y}H${up.x + 12}`;
      }
    }
    for (const { follower, followed } of packed.links) {
      links.push({
        id: `${followed}->${follower}`,
        path: thinPath(placeOf.get(follower)!, placeOf.get(followed)!),
        colour: lane.colour,
      });
    }

    bottom += 14;
    let closeRowY: number | null = null;
    if (lane.closable.length) {
      closeRowY = bottom;
      bottom += 32;
    }
    lanes.push({ ...lane, y: y0, path: path + rowsPath, gaps, closeRowY });
    top = bottom;
  }

  // A link to a task of another project: no row can show it.
  for (const edge of edges) {
    const lane = laneOf.get(edge.target)!;
    if (laneOf.get(edge.source) === lane) continue;
    links.push({
      id: edge.id,
      path: thinPath(placeOf.get(edge.target)!, placeOf.get(edge.source)!),
      colour: lane.colour,
    });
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
    links,
  };
}
