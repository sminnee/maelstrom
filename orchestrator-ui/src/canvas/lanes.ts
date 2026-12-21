import { hasNodeFooter } from '../selectors/lozenges';
import { ZONES, zoneRecord, type Zone } from '../protocol/progress';
import { buildEnded, type Worktree } from '../protocol/entities';
import { closingWorktrees, type Graph, type GraphNode } from '../selectors/graph';
import { laneColour, type LaneColour } from '../selectors/laneColour';
import { assignColumns } from './columns';
import { packFollowsRows } from './followsRows';
import { nodeLook, nodeNote, type NodeLook } from './nodeLook';
import { reduceEdges } from './reduce';

/** The geometry of the desk graph. */
export const GEOMETRY = {
  /** The space between two columns. */
  col: 160,
  /** The height of a row of quiet titles, and of a row that holds a card. */
  quietRow: 120,
  liveRow: 160,
  /** From the trunk down to its first Loose row. The trunk holds no node. */
  firstRow: 80,
  /** The least space between the nodes of one train line and the next line or the trunk. */
  lineGap: 40,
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
  /** From a box's top edge down to the line of its nodes. */
  boxTop: 32,
  /** From a node down to the bottom of its quiet title, and of a free agent's. */
  quietDepth: 64,
  freeDepth: 118,
  /** From a box's lowest card to its bottom edge. */
  boxFoot: 12,
  /** The least space between a box and the box of the next row. */
  boxGap: 10,
} as const;

/**
 * The parts of a node card, in px, as `TaskNode.module.css` and `NodeText.module.css` draw
 * them. The card's top is 20 px below the node; the padding and the border frame the rest.
 */
const CARD = {
  top: 20,
  frame: 6 + 7 + 2,
  title: 2 * 16,
  facts: 18,
  note: 2 * 15,
  action: 3 + 16,
  /** The footer of the **Dev env lozenge** and the **Gate lozenge**: `NodeFooter.module.css`. */
  footer: 4 + 16,
} as const;

/** How far below the node its card ends, from the parts in `CARD`. A quiet node has no card. */
function nodeCardBottom(node: GraphNode, look: NodeLook, acts: boolean): number {
  return (
    CARD.top +
    CARD.frame +
    CARD.title +
    CARD.facts +
    (nodeNote(node) ? CARD.note : 0) +
    (hasNodeFooter(node.worktree) ? CARD.footer : 0) +
    (acts && look.prominence === 'card' ? CARD.action : 0)
  );
}

/** Why a worktree in the "Can close" row can close, then its count of dirty files when it has any. */
export function closeReason(worktree: Worktree): string {
  const why =
    worktree.prState === 'merged' && worktree.prNumber
      ? `#${worktree.prNumber} merged`
      : worktree.branch
        ? 'no task'
        : 'detached';
  return worktree.dirtyFiles ? `${why}, ${worktree.dirtyFiles} dirty` : why;
}

/** A worktree that holds no node, or only done nodes: one chip in the "Can close" row. */
export interface Closable {
  worktree: Worktree;
  reason: string;
  /** The done or cancelled nodes of the worktree, which the lane does not draw, in the graph's order. */
  nodes: { node: GraphNode; look: NodeLook }[];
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
    const closable: Closable[] = closingWorktrees(group, byId).map((worktree) => ({
      worktree,
      reason: closeReason(worktree),
      nodes: [],
    }));
    const byWorktree = new Map(closable.map((entry) => [entry.worktree, entry]));
    const drawn: DeskLane['nodes'] = [];
    for (const entry of nodes) {
      const closing = entry.node.worktree && byWorktree.get(entry.node.worktree);
      (closing ? closing.nodes : drawn).push(entry);
    }
    return {
      id: group.id,
      label: group.label,
      warnings: group.warnings,
      ...laneColour(order.indexOf(group.id)),
      nodes: drawn,
      closable,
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
  /** The label of the node's project, when it sits on a train line in the lane of another project. */
  foreign: string | null;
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

/** A piece of a line, in the colour of one project. */
export interface Segment {
  /** The SVG path. */
  d: string;
  colour: string;
  dashed: boolean;
}

/** One **Train line**, in the lane that holds it. */
export interface TrainLine {
  /** The least id of its tasks. */
  id: string;
  /** Each piece in the lane colour of the follower that owns it. */
  segments: Segment[];
  /** Each piece of a row that passes over a branch, in the colour of the row. */
  gaps: Segment[];
}

/** The **Trunk** of a lane: the level line, its risers and its Loose rows. */
export interface Trunk {
  y: number;
  path: string;
}

export interface PackedLane extends DeskLane {
  /** The top of the lane head. */
  y: number;
  /** The train lines below the head, most advanced first. */
  lines: TrainLine[];
  /** Null when the lane has no Loose node and no free agent. */
  trunk: Trunk | null;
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

/**
 * One drawn link that a **Link cut** can remove: a row piece, a branch or a **Follows link**.
 * `d` is its hit path and `at` its cut point, in plane px.
 */
export interface LinkCut {
  id: string;
  follower: string;
  followed: string;
  d: string;
  at: { x: number; y: number };
}

export interface Packed {
  width: number;
  height: number;
  zones: ZoneColumn[];
  lanes: PackedLane[];
  stops: Stop[];
  boxes: Box[];
  links: ThinLink[];
  /** Each drawn link, with the two tasks it joins. A link that `reduceEdges` hides has none. */
  cuts: LinkCut[];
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

/** Task ids in number order: `NORT-7` before `NORT-10`. */
const byId = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

/** The tasks of a list, zone by zone. Running is in the order of `rank`. */
function zoneOrder(items: readonly Item[]): Item[] {
  return ZONES.flatMap((zone) => {
    const list = items.filter(({ look }) => look.zone === zone);
    return zone === 'running' ? list.sort((a, b) => rank(a) - rank(b)) : list;
  });
}

/** One train line before it has a place. */
interface LinePlan {
  id: string;
  /** The tasks, in zone order. */
  tasks: Item[];
  /** The tasks of this line that a task follows, after `reduceEdges`. */
  follows: Map<string, string[]>;
  /** The depth of each task in its zone, along the follows links of that zone. */
  depth: Map<string, number>;
  /** The longest run of linked tasks in each zone. */
  runs: Record<Zone, number>;
}

function planLine(tasks: Item[], followsOf: ReadonlyMap<string, string[]>): LinePlan {
  const ids = new Set(tasks.map(({ node }) => node.id));
  const follows = new Map(
    tasks.map(({ node }) => [node.id, (followsOf.get(node.id) ?? []).filter((id) => ids.has(id))]),
  );
  const columns = assignColumns(
    tasks.map(({ node, look }) => ({
      id: node.id,
      zone: look.zone,
      follows: follows.get(node.id)!,
    })),
  );
  return {
    id: [...ids].sort(byId)[0]!,
    tasks,
    follows,
    depth: new Map([...columns.byId].map(([id, at]) => [id, at.column])),
    runs: columns.widths,
  };
}

/**
 * The sets of tasks that the follows links join, directly or through other
 * tasks: one set for each set of two or more. Each set keeps the order of `tasks`.
 */
function joinedSets(tasks: readonly Item[], edges: readonly { source: string; target: string }[]) {
  const parent = new Map(tasks.map(({ node }) => [node.id, node.id]));
  const find = (id: string): string => {
    let root = id;
    while (parent.get(root) !== root) root = parent.get(root)!;
    return root;
  };
  for (const edge of edges) parent.set(find(edge.source), find(edge.target));
  const sets = new Map<string, Item[]>();
  for (const item of tasks) {
    const root = find(item.node.id);
    sets.set(root, [...(sets.get(root) ?? []), item]);
  }
  return [...sets.values()].filter((set) => set.length > 1);
}

/** Joins the pieces of one colour into one segment, in the order of their first piece. */
function mergeSegments(pieces: readonly { d: string; lane: LaneColour }[]): Segment[] {
  const byColour = new Map<string, Segment>();
  for (const { d, lane } of pieces) {
    const key = `${lane.colour}:${lane.dashed}`;
    const known = byColour.get(key);
    if (known) known.d += d;
    else byColour.set(key, { d, colour: lane.colour, dashed: lane.dashed });
  }
  return [...byColour.values()];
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
 * Gives each node, train line, trunk, worktree box, "Can close" row and thin
 * **Follows link** of the desk graph its place. The terms, and the lane that
 * holds a **Train line**, are those of `CONTEXT.md`.
 */
export function packLanes(
  graph: Graph,
  projectOrder: readonly string[],
  /** Whether the card of a node shows its action row: the next move is the user's. */
  acts: (node: GraphNode, look: NodeLook) => boolean,
): Packed {
  const G = GEOMETRY;
  // `acts` reads the node's tools, and `depth` asks it from several passes.
  const acting = new Map<string, boolean>();
  const actsOnce = (node: GraphNode, look: NodeLook) => {
    let on = acting.get(node.id);
    if (on === undefined) acting.set(node.id, (on = acts(node, look)));
    return on;
  };
  /** How far below a node its row needs room: its card, or its quiet title. */
  const depth = ({ node, look }: Item, free = false): number =>
    look.prominence === 'card'
      ? nodeCardBottom(node, look, actsOnce(node, look)) + G.boxFoot
      : free
        ? G.freeDepth
        : G.quietDepth + (hasNodeFooter(node.worktree) ? CARD.footer : 0);
  /**
   * The pitch from a row to the next. A row of cards grows so the next box starts below its
   * lowest card or footer. A row of plain quiet titles keeps `least`.
   */
  const pitch = (row: readonly Item[], least: number, lift: number) =>
    Math.max(
      least,
      ...row
        .filter(({ node, look }) => look.prominence === 'card' || hasNodeFooter(node.worktree))
        .map((item) => depth(item) + G.boxGap + G.boxTop + lift),
    );
  const desk = deskLanes(graph, projectOrder);
  const laneOf = new Map(desk.flatMap((lane) => lane.nodes.map(({ node }) => [node.id, lane])));
  const tasks = zoneOrder(
    desk.flatMap((lane) => lane.nodes).filter(({ node }) => node.kind !== 'freeAgent'),
  );
  const taskIds = new Set(tasks.map(({ node }) => node.id));
  const edges = reduceEdges(
    graph.edges.filter((e) => taskIds.has(e.source) && taskIds.has(e.target)),
    graph.nodes.map((n) => ({ id: n.id, buildEnded: buildEnded(n.task) })),
  );
  const followsOf = new Map<string, string[]>();
  for (const edge of edges) {
    followsOf.set(edge.target, [...(followsOf.get(edge.target) ?? []), edge.source]);
  }
  const plans = joinedSets(tasks, edges).map((set) => planLine(set, followsOf));
  const onLine = new Set(plans.flatMap((plan) => plan.tasks.map(({ node }) => node.id)));
  const hostOf = (plan: LinePlan) =>
    desk.find((lane) => plan.tasks.some(({ node }) => laneOf.get(node.id) === lane))!;
  const looseOf = (lane: DeskLane) =>
    tasks.filter(({ node }) => laneOf.get(node.id) === lane && !onLine.has(node.id));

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
      ...desk.map((lane) =>
        looseCols(looseOf(lane).filter(({ look }) => look.zone === zone).length),
      ),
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
  const cuts: LinkCut[] = [];
  const cut = (follower: string, followed: string, d: string, x: number, y: number) =>
    cuts.push({ id: `${followed}->${follower}`, follower, followed, d, at: { x, y } });
  const placeOf = new Map<string, { x: number; y: number }>();
  const counts = zoneRecord(() => 0);
  for (const lane of desk) {
    for (const { look } of lane.nodes) counts[look.zone] += 1;
  }
  let top = 0;
  let bottom = 0;

  const put = (item: Item, px: number, py: number, free = false, foreign: string | null = null) => {
    stops.push({ ...item, x: px, y: py, free, foreign });
    placeOf.set(item.node.id, { x: px, y: py });
    bottom = Math.max(bottom, py + depth(item, free));
  };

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
      boxes.push({
        worktree: node.worktree,
        x: row[i]!.x - 24,
        y: y - G.boxTop - lift,
        width: row[end]!.x - row[i]!.x + 152,
        height: G.boxTop + lift + Math.max(...run.map((item) => depth(item))),
        built: run.some((item) => item.look.built),
      });
      i = end;
    }
  };

  const columnOf = (plan: LinePlan, item: Item) => {
    const z = at[item.look.zone];
    return z.offset + z.cols - 1 - (plan.depth.get(item.node.id) ?? 0);
  };

  /** Places one train line with its first row at `y0`, in the lane `host`. */
  const placeLine = (plan: LinePlan, host: DeskLane, y0: number): TrainLine => {
    const itemOf = new Map(plan.tasks.map((item) => [item.node.id, item]));
    const packed = packFollowsRows(
      plan.tasks.map((item) => ({
        id: item.node.id,
        column: columnOf(plan, item),
        follows: plan.follows.get(item.node.id)!,
      })),
    );
    // The rows of a line are shared across its zones, so a row is as high as its highest node.
    const rowY: number[] = [y0];
    const rowCount = Math.max(0, ...packed.rows.map((r) => r.row + 1));
    for (let r = 0; r < rowCount; r += 1) {
      const items = packed.rows
        .filter((row) => row.row === r)
        .flatMap((row) => row.ids.map((id) => itemOf.get(id)!));
      const live = items.some((item) => item.look.prominence === 'card');
      rowY.push(rowY[r]! + pitch(items, live ? G.liveRow : G.quietRow, 0));
    }
    /** Each piece of the line, owned by the follower at its left end. */
    const pieces: { d: string; lane: DeskLane }[] = [];
    /** The pieces that can cross: each level piece of a row, and each branch upright. */
    const levels: { y: number; from: number; to: number; lane: DeskLane }[] = [];
    const uprights: { x: number; from: number; to: number }[] = [];
    for (const row of packed.rows) {
      const y = rowY[row.row]!;
      // Left to right.
      const items = [...row.ids].reverse().map((id) => {
        const item = itemOf.get(id)!;
        const z = at[item.look.zone];
        return { ...item, x: z.first + (columnOf(plan, item) - z.offset) * G.col };
      });
      for (const item of items) {
        const own = laneOf.get(item.node.id)!;
        put(item, item.x, y, false, own === host ? null : own.label);
      }
      boxRuns(items, y, 0);
      items.slice(0, -1).forEach((item, i) => {
        const lane = laneOf.get(item.node.id)!;
        const to = items[i + 1]!.x;
        pieces.push({ d: `M${item.x} ${y}H${to}`, lane });
        cut(item.node.id, items[i + 1]!.node.id, `M${item.x} ${y}H${to}`, (item.x + to) / 2, y);
        levels.push({ y, from: item.x, to, lane });
      });
      if (row.joins !== null) {
        const head = items.at(-1)!;
        const lane = laneOf.get(head.node.id)!;
        const joined = placeOf.get(row.joins)!;
        const d = `M${head.x} ${y}H${joined.x - 56}L${joined.x - 28} ${y - 28}V${joined.y + 28}L${joined.x} ${joined.y}`;
        pieces.push({ d, lane });
        cut(head.node.id, row.joins, d, (head.x + joined.x - 56) / 2, y);
        levels.push({ y, from: head.x, to: joined.x - 56, lane });
        uprights.push({ x: joined.x - 28, from: joined.y + 28, to: y - 28 });
      }
    }
    const gaps: { d: string; lane: DeskLane }[] = [];
    for (const level of levels) {
      for (const up of uprights) {
        const crosses =
          level.from < up.x && up.x < level.to && up.from < level.y && level.y < up.to;
        if (crosses) gaps.push({ d: `M${up.x - 12} ${level.y}H${up.x + 12}`, lane: level.lane });
      }
    }
    for (const { follower, followed } of packed.links) {
      const from = placeOf.get(follower)!;
      const to = placeOf.get(followed)!;
      const path = thinPath(from, to);
      links.push({ id: `${followed}->${follower}`, path, colour: laneOf.get(follower)!.colour });
      cut(follower, followed, path, (from.x + to.x) / 2, (from.y + to.y) / 2);
    }
    return { id: plan.id, segments: mergeSegments(pieces), gaps: mergeSegments(gaps) };
  };

  for (const lane of desk) {
    const right = (plan: LinePlan) => Math.max(...plan.tasks.map((item) => columnOf(plan, item)));
    const hosted = plans
      .filter((plan) => hostOf(plan) === lane)
      .sort((a, b) => right(b) - right(a) || byId(a.id, b.id));
    const loose = looseOf(lane);
    const free = lane.nodes.filter(({ node }) => node.kind === 'freeAgent');
    const empty = !loose.length && !free.length && !lane.closable.length && !lane.warnings.length;
    if (!hosted.length && empty) continue;
    const y0 = Math.ceil((top + 76) / 40) * 40;
    bottom = y0 + 62;

    const lines: TrainLine[] = [];
    let y = y0;
    for (const plan of hosted) {
      lines.push(placeLine(plan, lane, y));
      y = Math.ceil((bottom + G.lineGap) / 40) * 40;
    }

    let trunk: Trunk | null = null;
    if (loose.length || free.length) {
      const trunkY = y;
      let rowsPath = '';
      /** The y that the riser of each zone comes down to. */
      const riser = new Map<Zone, number>();
      for (const zone of ZONES) {
        const z = at[zone];
        let ry = trunkY + G.firstRow;
        const inZone = loose.filter(({ look }) => look.zone === zone);
        for (const row of packRows(groupByWorktree(inZone), z.cols)) {
          const live = row.some(({ look }) => look.prominence === 'card');
          const line = ry - G.looseDrop;
          // A Loose row fills from the right, from its turn at the end of the zone.
          const items = row.map((item, i) => ({ ...item, x: z.first + (z.cols - 1 - i) * G.col }));
          for (const item of items) put(item, item.x, ry);
          // The box holds the line, so its label sits above the line.
          boxRuns([...items].reverse(), ry, G.looseBoxLift);
          rowsPath += `M${z.turn + 40} ${ry - 40}L${z.turn + 40 - 16} ${line}H${items.at(-1)!.x}`;
          for (const item of items) rowsPath += `M${item.x} ${line}V${ry}`;
          riser.set(zone, Math.max(riser.get(zone) ?? 0, ry - 40));
          ry += pitch(row, live ? G.looseLiveRow : G.quietRow, G.looseBoxLift);
        }
        // A free agent is on no line: it sits below the rows of its zone.
        free
          .filter(({ look }) => look.zone === zone)
          .forEach((item, i) => put(item, z.first + i * G.col, ry, true));
      }
      let path = `M52 ${trunkY}H${width - 40}`;
      for (const [zone, to] of riser) {
        const z = at[zone];
        path += `M${z.turn} ${trunkY}L${z.turn + 40} ${trunkY + 40}V${to}`;
      }
      trunk = { y: trunkY, path: path + rowsPath };
    }

    bottom += 14;
    let closeRowY: number | null = null;
    if (lane.closable.length) {
      closeRowY = bottom;
      bottom += 32;
    }
    lanes.push({ ...lane, y: y0 - 62, lines, trunk, closeRowY });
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
    links,
    cuts,
  };
}
