import type { LineRange } from '../protocol/entities';
/**
 * Every query key, in one place. A list key is a prefix of no detail key, so
 * invalidating `tasks.all()` reaches both and invalidating `tasks.list()`
 * reaches only the list.
 */
export const keys = {
  projects: () => ['projects'] as const,
  worktrees: () => ['worktrees'] as const,
  desk: () => ['desk'] as const,
  host: () => ['host'] as const,
  client: () => ['client'] as const,
  /** The install's body: this server's with no host, else the named **Remote host**'s. */
  system: (host?: string) => (host ? (['system', host] as const) : (['system'] as const)),
  /** The browser's sign-in. Not part of the world: no notice names it. */
  auth: () => ['auth'] as const,
  gateJobs: () => ['gateJobs'] as const,
  /** Whether voice mode can work. Not part of the world: no notice names it. */
  voice: () => ['voice'] as const,
  /** The VAPID key, and this browser's **Push device**. Not part of the world: no notice names them. */
  push: {
    key: () => ['push', 'key'] as const,
    device: (id: string) => ['push', 'device', id] as const,
  },
  attention: () => ['attention'] as const,
  /**
   * The **Secret store**: its state, and each Secret's name, scope and date. No key holds a
   * value. Not part of the world: no notice names them.
   */
  secrets: {
    all: () => ['secrets'] as const,
    store: () => ['secrets', 'store'] as const,
    list: () => ['secrets', 'list'] as const,
  },
  /** A file an agent read, by its `/api/files/{id}` URL and the hash it saw. Not part of the world. */
  readImage: (url: string, sha256: string | null) => ['file', url, sha256] as const,
  tasks: {
    all: () => ['tasks'] as const,
    list: () => ['tasks', 'list'] as const,
    detail: (id: string) => ['tasks', 'detail', id] as const,
    /** Every detail, and no list: a prefix of each `detail` key. */
    details: () => ['tasks', 'detail'] as const,
  },
  agents: {
    all: () => ['agents'] as const,
    list: () => ['agents', 'list'] as const,
    detail: (id: string) => ['agents', 'detail', id] as const,
    details: () => ['agents', 'detail'] as const,
  },
  /** Read straight from Linear, so keyed per project rather than off the world. */
  linear: {
    issues: (project: string) => ['linear', 'issues', project] as const,
  },
  /** A project's docs, read from its `_main` on each fetch. */
  projectDocs: {
    list: (project: string) => ['projectDocs', project, 'list'] as const,
    file: (project: string, path: string) => ['projectDocs', project, 'file', path] as const,
  },
  worktreeChanges: {
    all: () => ['worktreeChanges'] as const,
    of: (worktreeId: string) => ['worktreeChanges', worktreeId] as const,
    changes: (worktreeId: string) => ['worktreeChanges', worktreeId, 'changes'] as const,
    diff: (worktreeId: string, rev: string) =>
      ['worktreeChanges', worktreeId, 'diff', rev] as const,
    file: (worktreeId: string, rev: string, path: string, oldPath: string | null) =>
      ['worktreeChanges', worktreeId, 'file', rev, path, oldPath] as const,
    tree: (worktreeId: string, rev: string) =>
      ['worktreeChanges', worktreeId, 'tree', rev] as const,
    excerpt: (worktreeId: string, rev: string, path: string, range: LineRange | null) =>
      ['worktreeChanges', worktreeId, 'excerpt', rev, path, range?.start, range?.end] as const,
  },
  documents: {
    all: () => ['documents'] as const,
    list: () => ['documents', 'list'] as const,
    details: () => ['documents', 'detail'] as const,
    /** A version's key extends the document's, so invalidating the document hits each version. */
    detail: (id: string, version?: number) =>
      version === undefined
        ? (['documents', 'detail', id] as const)
        : (['documents', 'detail', id, version] as const),
  },
  /** The list, and each operation's log: a running one's log grows per step. */
  operations: {
    all: () => ['operations'] as const,
    list: () => ['operations', 'list'] as const,
    log: (id: string) => ['operations', 'log', id] as const,
  },
  comms: {
    all: () => ['comms'] as const,
    list: () => ['comms', 'list'] as const,
    detail: (id: string) => ['comms', 'detail', id] as const,
    details: () => ['comms', 'detail'] as const,
  },
};
