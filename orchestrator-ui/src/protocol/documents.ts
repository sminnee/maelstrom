import type { AgentId, CommentId, DocumentId, RequestId, TaskId } from './ids';

export type DocumentKind = 'plan' | 'tasks' | 'pr' | 'review' | 'verification' | 'other';

export type DocumentStatus =
  | 'draft'
  | 'awaiting-review'
  | 'approved'
  | 'changes-requested'
  | 'superseded'
  /** Its review ended with nobody answering — see `CONTEXT.md`, "Stale prompt". */
  | 'stale';

/**
 * Where a document came from, so the backend knows how approve and request
 * changes map back. The UI never reads this.
 */
export type DocumentSource =
  | { type: 'plan_review'; requestId: RequestId; planFilePath: string }
  /**
   * One file a `<doc-file>` tag named. `filename` is the worktree-relative
   * path and the document's identity; `fileId` is the file registry's id, and
   * null when the file could not be read.
   */
  | { type: 'draft_file'; fileId: string | null; filename: string }
  /** A task's document read back from the store, with no live presentation — see `docs/specs/tasks/CONTEXT.md`, "Task document". */
  | { type: 'stored'; name: string };

/** The review group a document is a member of — see `docs/specs/tasks/CONTEXT.md`, "Review group". */
export interface DocumentGroup {
  id: string;
  title: string;
  /** The member's place in the tag, which for a task set is the chain's order. */
  position: number;
}

/** A task that links a document, or one fragment of it. `fragment` is `''` for the whole. */
export interface DocumentLink {
  taskId: TaskId;
  fragment: string;
}

export interface Document {
  id: DocumentId;
  agentId: AgentId;
  taskId: TaskId;
  kind: DocumentKind;
  title: string;
  markdown: string;
  version: number;
  status: DocumentStatus;
  source: DocumentSource;
  group: DocumentGroup;
  /** An archived document is left out of the tab picker. A free agent's is never archived. */
  archived: boolean;
  /** The tasks that link this document. */
  links: DocumentLink[];
}

/** One stored version of a document, as the version picker lists it. */
export interface DocumentVersion {
  version: number;
  title: string;
  createdAt: string;
  reviewStatus: DocumentStatus;
}

/**
 * One document as its detail route answers it. `ref` names the stored Task
 * document; a free agent's document has none, and no versions or fragments.
 * `fragments` are the latest version's heading slugs: a link may name only these.
 */
export type DocumentDetail = Document & {
  ref: string | null;
  versions: DocumentVersion[];
  fragments: string[];
};

/**
 * Where a comment sits. The W3C TextQuoteSelector trio (`quote`, `prefix`,
 * `suffix`) is canonical; `start`/`end` cache offsets into that version's
 * markdown source.
 */
export interface Anchor {
  quote: string;
  prefix: string;
  suffix: string;
  start: number;
  end: number;
}

export interface Comment {
  id: CommentId;
  documentId: DocumentId;
  version: number;
  author: 'user' | AgentId;
  anchor: Anchor;
  body: string;
  resolved: boolean;
  createdAt: string;
}
