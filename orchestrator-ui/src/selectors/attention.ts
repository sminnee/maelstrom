import type { Attention, AttentionKind } from '../protocol/attention';
import type { GraphNode } from './graph';

// `_RANK` in the server's `waiting.py` matches.
const RANK: Partial<Record<AttentionKind, number>> = {
  secret_unlock: 0,
  login: 1,
  plan_review: 2,
  document_review: 3,
  question: 4,
  permission: 5,
};
const rank = (kind: AttentionKind) => RANK[kind] ?? 6;
/** `a` before `b`: by kind, then oldest first. */
export const byRank = (a: Attention, b: Attention) =>
  rank(a.kind) - rank(b.kind) || a.raisedAt.localeCompare(b.raisedAt);

/**
 * The nodes in state `needs-attention`, ordered by each node's best-ranked
 * open item, oldest first within a rank.
 */
export function attentionNodes(nodes: readonly GraphNode[]): GraphNode[] {
  return (
    nodes
      .filter((n) => n.progress.state === 'needs-attention')
      // A node is in this state only through an open item, so `best` exists.
      .map((node) => ({ node, best: [...node.attention].sort(byRank)[0]! }))
      .sort((a, b) => byRank(a.best, b.best))
      .map(({ node }) => node)
  );
}

/**
 * The nodes in state `unanswered`, oldest last message first: the agent that
 * has waited longest for a reply leads.
 */
export function unansweredNodes(nodes: readonly GraphNode[]): GraphNode[] {
  const spokeAt = (n: GraphNode) => n.agent?.lastMessageAt ?? '';
  return nodes
    .filter((n) => n.progress.state === 'unanswered')
    .sort((a, b) => spokeAt(a).localeCompare(spokeAt(b)));
}

/**
 * The node the attention tag should take the user to next, cycling from
 * `current`. The asking nodes come first, then the unanswered ones.
 */
export function nextAttentionNode(
  nodes: readonly GraphNode[],
  current: string | null,
): string | null {
  const ids = [...attentionNodes(nodes), ...unansweredNodes(nodes)].map((n) => n.id);
  if (ids.length === 0) return null;
  const index = current ? ids.indexOf(current) : -1;
  return ids[(index + 1) % ids.length] ?? null;
}
