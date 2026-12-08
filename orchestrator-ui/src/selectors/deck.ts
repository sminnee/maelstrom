import { doneStatuses, type StatusMove } from '../protocol/entities';
import { isActionable } from '../protocol/phase';
import { ZONES, progressOf, zoneForState, zoneRecord, type Zone } from '../protocol/progress';
import type { WorldView } from './world';
import type { Filters } from './filters';
import { deriveGraph, drawnNodeIds, nodeZone, type GraphGroup, type GraphNode } from './graph';
import { projectLaneColour, projectOrder, type LaneColour } from './laneColour';

export interface DeckOptions {
  filters: Filters;
}

export interface Deck {
  /** The drawn nodes, bucketed by zone. */
  zones: Record<Zone, GraphNode[]>;
  /** How many nodes each zone holds, for its tab. */
  counts: Record<Zone, number>;
  /**
   * One lane per project with a drawn node, in project id order. Empty when
   * the nodes come from fewer than two projects: a view then draws no lanes.
   */
  lanes: DeckLane[];
}

/** One project's share of the deck: its nodes, bucketed by zone, in its lane colour. */
export interface DeckLane extends LaneColour {
  /** The project id: the nodes' `groupId`. */
  id: string;
  label: string;
  /** The project's **Project warnings**. */
  warnings: string[];
  /** The lane's nodes, in each zone's deck order. */
  zones: Record<Zone, GraphNode[]>;
  /** How many nodes the lane holds over all zones. */
  count: number;
}

/**
 * The deck list: the same nodes the canvas draws, bucketed by zone instead of
 * laid out left to right.
 *
 * It calls `deriveGraph` and `deskLanes` rather than re-reading the world, so the list and the
 * canvas cannot disagree about what is drawn or what state it is in. The done nodes of a
 * worktree that can close are left out, as the graph leaves them out.
 *
 * The lanes reuse `deriveGraph`'s groups, so the canvas and the deck agree on
 * lane order and label. A project with only empty worktrees has no node, so
 * it gets no lane.
 *
 * Inside a zone the nodes needing the user come first, then the unanswered
 * ones. The canvas shows the whole board, so a glow or a border carries that;
 * a list cannot, so it sorts. The order is otherwise `deriveGraph`'s, which
 * is oldest first.
 */
export function deriveDeck(world: WorldView, opts: DeckOptions): Deck {
  const graph = deriveGraph(world, { filters: opts.filters });
  const order = projectOrder(world);
  const drawn = drawnNodeIds(graph);
  const nodes = graph.nodes.filter((node) => drawn.has(node.id));
  const zones = zoneRecord<GraphNode[]>(() => []);
  for (const node of nodes) zones[nodeZone(node)].push(node);
  for (const zone of ZONES) {
    // A stable sort, so each band keeps `deriveGraph`'s order.
    zones[zone] = [...zones[zone]].sort((a, b) => callRank(a) - callRank(b));
  }
  return {
    zones,
    lanes: deriveLanes(graph.groups, zones, order, drawn),
    counts: zoneRecord((zone) => zones[zone].length),
  };
}

/** The deck's lanes: each zone split by project, a stable split of the sorted zone lists. */
function deriveLanes(
  groups: GraphGroup[],
  zones: Record<Zone, GraphNode[]>,
  order: readonly string[],
  drawn: ReadonlySet<string>,
): DeckLane[] {
  const lanes = groups
    .map((g) => ({ ...g, nodeIds: g.nodeIds.filter((id) => drawn.has(id)) }))
    .filter((g) => g.nodeIds.length > 0)
    .map((g): DeckLane => ({
      id: g.id,
      label: g.label,
      warnings: g.warnings,
      ...projectLaneColour(order, g.id),
      zones: zoneRecord(() => []),
      count: g.nodeIds.length,
    }));
  if (lanes.length < 2) return [];
  const byId = new Map(lanes.map((lane) => [lane.id, lane]));
  for (const zone of ZONES) {
    for (const node of zones[zone]) byId.get(node.groupId)?.zones[zone].push(node);
  }
  return lanes;
}

/** How strongly a node calls for the user: an ask, then an unread message, then the rest. */
function callRank(node: GraphNode): number {
  if (node.progress.state === 'needs-attention') return 0;
  return node.progress.state === 'unanswered' ? 1 : 2;
}

/** What a zone is called. The words the kanban heads and the canvas's zone strip use. */
export function zoneLabel(zone: Zone): string {
  switch (zone) {
    case 'done':
      return 'Done';
    case 'built':
      return 'Built';
    case 'running':
      return 'Running';
    case 'queued':
      return 'Queued';
    case 'todo':
      return 'Next';
  }
}

/**
 * The text of a zone's tab in the list on a phone. It shows five tabs side by side,
 * so the two long names are short. The tab keeps `zoneLabel` as its name.
 */
export function zoneTabLabel(zone: Zone): string {
  switch (zone) {
    case 'queued':
      return 'Q';
    case 'running':
      return 'Run';
    default:
      return zoneLabel(zone);
  }
}

/** What a zone with nothing in it says, in its own words rather than "no results". */
export function emptyZoneWords(zone: Zone): string {
  switch (zone) {
    case 'done':
      return 'Nothing finished yet.';
    case 'built':
      return 'No PR waits on you to merge it.';
    case 'running':
      return 'Nothing is running.';
    case 'queued':
      return 'Nothing is waiting on other work.';
    case 'todo':
      return 'Nothing is ready to start.';
  }
}

/**
 * The status a drop on each zone sets. Running has none: a drop never launches.
 * Queued has none: only follows make a task wait.
 */
const DROP_STATUS: Record<Zone, StatusMove | null> = {
  queued: null,
  todo: 'todo',
  running: null,
  built: 'built',
  done: 'done',
};

/**
 * The status a drop of `node` on `zone` sets, or null when the drop is refused.
 *
 * A drop is legal when its status differs from the current one and puts the
 * node in `zone`. The zone is predicted with `progressOf`, the reading the
 * board draws from, so a card always lands in the column it was dropped on.
 * `actionable` is predicted with `isActionable`, the server's rule.
 *
 * Only a task drags. A free agent has no status, and an opening node or one an
 * operation holds has no settled zone. A template never draws.
 */
export function dropStatus(
  node: GraphNode,
  zone: Zone,
  tasks: WorldView['tasks'],
): StatusMove | null {
  const { task } = node;
  if (node.kind !== 'task' || !task || node.zone || nodeZone(node) === zone) return null;
  const move = DROP_STATUS[zone];
  if (!move) return null;
  // The server resolves `done` to the task's done status.
  const done = doneStatuses(task.postMerge);
  const status = move === 'done' ? done[0]! : move;
  if (status === task.status || (move === 'done' && task.done)) return null;
  const moved = { ...task, status, done: done.includes(status) };
  const actionable = isActionable(moved, tasks);
  const predicted = progressOf(
    { ...moved, actionable },
    node.agent,
    node.attention,
    node.worktree?.gate ?? null,
  );
  return zoneForState(predicted.state) === zone ? move : null;
}
