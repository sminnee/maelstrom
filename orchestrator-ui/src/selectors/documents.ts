import type { DocumentKind, DocumentLink, DocumentStatus } from '../protocol/documents';
import type { TaskId } from '../protocol/ids';
import { describeDocumentStatus } from './status';
import type { DocumentRow, WorldView } from './world';

/** One review group as a list shows it. */
export interface ReviewGroup {
  id: string;
  title: string;
  status: DocumentStatus;
  /** The current members, in tag order. */
  members: DocumentRow[];
}

/**
 * The current members of review group `groupId`, in tag order. A superseded
 * member was dropped from its group, so it is left out — see `docs/specs/tasks/CONTEXT.md`,
 * "Review group".
 */
export function groupMembers<T extends DocumentRow>(documents: readonly T[], groupId: string): T[] {
  return documents
    .filter((d) => d.group.id === groupId && d.status !== 'superseded')
    .sort((a, b) => a.group.position - b.group.position);
}

/** `documents` as review groups, in the order each group first appears. */
export function reviewGroups(documents: readonly DocumentRow[]): ReviewGroup[] {
  const ids = [...new Set(documents.map((d) => d.group.id))];
  return ids.flatMap((id) => {
    const members = groupMembers(documents, id);
    const head = members[0];
    if (!head) return [];
    return [{ id, title: head.group.title, status: head.status, members }];
  });
}

/** One document of a node: one its task or free agent owns, or one its task links. */
export interface CardDocument {
  doc: DocumentRow;
  title: string;
  /** Another task owns it; this node's task links it. */
  linked: boolean;
  /** The heading a linked entry names, which its tab scrolls to. */
  fragment?: string;
}

/**
 * The documents of a node: those its task owns, by review group, then one
 * entry per link of its task. A free agent has no task, so it has the
 * documents of that agent alone. Archived ones are left out. The **Expanded
 * node** and the **Tab picker** both read this.
 */
export function nodeDocuments(
  world: WorldView,
  taskId: string | null,
  agentId: string | null,
): CardDocument[] {
  const all = Object.values(world.documents);
  const owned = all.filter((d) =>
    taskId ? d.taskId === taskId : !!agentId && d.agentId === agentId,
  );
  const linked = taskId
    ? all.flatMap((doc) =>
        doc.links
          .filter((link) => link.taskId === taskId)
          .map((link) => ({
            doc,
            title: link.fragment ? `${doc.title} #${link.fragment}` : doc.title,
            linked: true,
            fragment: link.fragment,
          })),
      )
    : [];
  return [
    ...reviewGroups(owned).flatMap((g) =>
      g.members.map((doc) => ({ doc, title: doc.title, linked: false })),
    ),
    ...linked,
  ].filter(({ doc }) => !doc.archived);
}

/** How a document reads in the **Tab picker**, and as the hover words of a short label. */
export const documentLabel = ({ doc, title }: CardDocument) =>
  `${title} v${doc.version} · ${describeDocumentStatus(doc.status)}`;

/** A document's kind, as its meta line, its outline and a short label name it. */
export const KIND_WORDS: Record<DocumentKind, string> = {
  plan: 'Plan',
  tasks: 'Task set',
  pr: 'PR',
  review: 'Review',
  verification: 'Verification',
  other: 'Document',
};

/**
 * The short labels of a node's documents, in a Stage menu or on the **Expanded node**: the kind
 * and the version, "Plan · v3". Two documents with the same words add their title, so that they
 * stay apart: "Task set · v1 · Task 1", and two with the same title add the document id.
 */
export function documentMenuLabels(docs: readonly CardDocument[]): string[] {
  const short = docs.map(({ doc }) => `${KIND_WORDS[doc.kind] ?? 'Document'} · v${doc.version}`);
  const titled = apart(short, (label, i) => `${label} · ${docs[i]!.title}`);
  // A menu keys its busy state on the label, so two equal titles still part: by the document id.
  return apart(titled, (label, i) => `${label} · ${docs[i]!.doc.id}`);
}

/** `labels`, with each label that is not unique made longer by `more`. */
function apart(labels: string[], more: (label: string, i: number) => string): string[] {
  return labels.map((label, i) =>
    labels.indexOf(label) !== labels.lastIndexOf(label) ? more(label, i) : label,
  );
}

/** The current members of `doc`'s review group, in tag order. */
export function groupOf(world: WorldView, doc: DocumentRow): DocumentRow[] {
  return groupMembers(Object.values(world.documents), doc.group.id);
}

/** The tasks that link one place in a document: `fragment` is `''` for the whole. */
export interface FragmentLinks {
  fragment: string;
  taskIds: TaskId[];
}

/**
 * `links` grouped by the place each names: the whole document first, then
 * each fragment in the order of `fragments`, the document's heading order. A
 * fragment a later version dropped still has its links, so it follows them.
 */
export function linksByFragment(
  links: readonly DocumentLink[],
  fragments: readonly string[],
): FragmentLinks[] {
  const order = ['', ...fragments, ...links.map((l) => l.fragment)];
  return [...new Set(order)].flatMap((fragment) => {
    const taskIds = links.filter((l) => l.fragment === fragment).map((l) => l.taskId);
    return taskIds.length ? [{ fragment, taskIds }] : [];
  });
}

/** The `UiState.later` key of a document's review: its group and version. */
export function reviewLaterKey(groupKey: string, version: number): string {
  return `review:${groupKey}@v${version}`;
}
