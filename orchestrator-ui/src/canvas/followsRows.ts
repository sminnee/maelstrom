/** One node of one lane as the packer sees it. */
export interface RowInput {
  id: string;
  /** The column on the desk, over all zones. A higher column is further right. */
  column: number;
  /** The last column of the node's zone. A row turns back to the lane line after it. */
  zoneEnd: number;
  /** Ids this node follows. An id not in the input is ignored. */
  follows: readonly string[];
}

/** One **Follows row**: a run of nodes where each one follows the node to its right. */
export interface FollowsRow {
  /** The nodes, from the head (rightmost) to the leftmost. */
  ids: string[];
  row: number;
  /** The columns the row reserves, from its leftmost node. */
  from: number;
  to: number;
  /** The id of the node that the head joins by a branch, or null when the row turns back. */
  joins: string | null;
}

/** A follows link that no row and no branch shows. */
export interface RowlessLink {
  follower: string;
  followed: string;
}

export interface FollowsRows {
  rows: FollowsRow[];
  links: RowlessLink[];
}

/** The follows links of one lane, as rows show them. */
interface Chains {
  /** The node that continues each node's row, to its left. */
  next: Map<string, string>;
  /** The node that the head of each branch row joins. */
  joins: Map<string, string>;
  links: RowlessLink[];
}

/**
 * Says how a row shows each follows link. Only the order of the columns
 * counts, so a caller that has no zone widths yet can pass any column numbers
 * in the right order.
 *
 * A node continues the row of the nearest node to its right that it follows
 * and that no node continues yet. Nearer followers claim first. When each
 * such node has a continuation, the node starts a branch row: it joins the
 * nearest of them from a row below. A followed node that is not right of its
 * follower can share no row with it, so that link is a `RowlessLink`, as is
 * each second followed node.
 */
function chainFollows(nodes: readonly Pick<RowInput, 'id' | 'column' | 'follows'>[]): Chains {
  const columnOf = new Map(nodes.map((n) => [n.id, n.column]));
  const column = (id: string) => columnOf.get(id)!;
  const next = new Map<string, string>();
  const joins = new Map<string, string>();
  const links: RowlessLink[] = [];
  // A stable sort, so a followed node comes before its follower, and nodes of
  // one column keep their input order.
  for (const node of [...nodes].sort((a, b) => b.column - a.column)) {
    const known = [...new Set(node.follows)].filter((id) => columnOf.has(id) && id !== node.id);
    const ahead = known
      .filter((id) => column(id) > node.column)
      .sort((a, b) => column(a) - column(b));
    const free = ahead.find((id) => !next.has(id));
    const shown = free ?? ahead[0];
    if (free !== undefined) next.set(free, node.id);
    else if (shown !== undefined) joins.set(node.id, shown);
    for (const followed of known) {
      if (followed !== shown) links.push({ follower: node.id, followed });
    }
  }
  return { next, joins, links };
}

/**
 * The nodes that a Follows row or a branch holds. Each other node is a Loose
 * node. `column` needs only the right order: see `chainFollows`.
 */
export function rowNodes(
  nodes: readonly Pick<RowInput, 'id' | 'column' | 'follows'>[],
): Set<string> {
  const { next, joins } = chainFollows(nodes);
  return new Set([...next.keys(), ...next.values(), ...joins.keys()]);
}

/**
 * Packs the nodes of one lane that a follows link joins into Follows rows.
 * Pure and deterministic. `chainFollows` says which nodes share a row.
 *
 * A row reserves each column from its leftmost node to the end of its head's
 * zone, where it turns back. A branch row reserves up to the column before
 * the node it joins. Rows pack first-fit, by the zone of the head, leftmost
 * first, then in input order. A row that turns back goes below each row that
 * turns back in a zone it starts in or passes through, so the riser of a
 * Follows row crosses no such row. A branch row packs straight after the row
 * it joins, on the first free row below that row.
 */
export function packFollowsRows(nodes: readonly RowInput[]): FollowsRows {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const column = (id: string) => byId.get(id)!.column;
  const { next, joins, links } = chainFollows(nodes);
  const continues = new Set(next.values());

  const tracks = nodes
    .filter((n) => !continues.has(n.id))
    .map((head) => {
      const ids = [head.id];
      for (let id = next.get(head.id); id !== undefined; id = next.get(id)) ids.push(id);
      return { ids, head, tail: byId.get(ids.at(-1)!)! };
    });
  const branches = tracks.filter((t) => joins.has(t.head.id));
  // The sort is stable, so input order decides in one head zone.
  const mains = tracks
    .filter((t) => !joins.has(t.head.id) && t.ids.length > 1)
    .sort((a, b) => a.head.zoneEnd - b.head.zoneEnd);

  const taken = new Map<number, Set<number>>();
  const isFree = (from: number, to: number, row: number) => {
    for (let c = from; c <= to; c += 1) if (taken.get(c)?.has(row)) return false;
    return true;
  };
  const rowOf = new Map<string, number>();
  const rows: FollowsRow[] = [];
  /** The lowest row that turns back in each zone, by the zone's last column. */
  const turned = new Map<number, number>();

  const place = (track: (typeof tracks)[number], floor: number) => {
    const parent = joins.get(track.head.id) ?? null;
    const to = parent === null ? track.head.zoneEnd : column(parent) - 1;
    let row = floor;
    while (!isFree(track.tail.column, to, row)) row += 1;
    for (let c = track.tail.column; c <= to; c += 1) {
      taken.set(c, (taken.get(c) ?? new Set()).add(row));
    }
    for (const id of track.ids) rowOf.set(id, row);
    rows.push({ ids: track.ids, row, from: track.tail.column, to, joins: parent });
    if (parent === null) {
      turned.set(track.head.zoneEnd, Math.max(turned.get(track.head.zoneEnd) ?? -1, row));
    }
    for (const branch of branches) {
      const joined = joins.get(branch.head.id)!;
      if (track.ids.includes(joined)) place(branch, rowOf.get(joined)! + 1);
    }
  };
  for (const track of mains) {
    let floor = 0;
    for (const [zoneEnd, row] of turned) {
      if (zoneEnd >= track.tail.zoneEnd && zoneEnd < track.head.zoneEnd) {
        floor = Math.max(floor, row + 1);
      }
    }
    place(track, floor);
  }
  return { rows, links };
}
