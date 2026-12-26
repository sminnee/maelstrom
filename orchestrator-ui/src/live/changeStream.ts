import type { QueryClient, QueryKey } from '@tanstack/react-query';
import type { ApiClient } from '../api/http';
import { keys } from '../api/keys';
import type { ChangeNotice } from '../api/types';
import { marked } from '../perf/marks';
import { refreshRows, type RowKind } from './rowPatch';

/**
 * The part of an `EventSource` the stream uses, so a test can drive a fake
 * one. A real `EventSource` satisfies it as-is.
 */
export interface EventSourceLike {
  readonly readyState: number;
  onopen: (() => void) | null;
  onerror: (() => void) | null;
  addEventListener(type: string, listener: (event: { data: string }) => void): void;
  close(): void;
}

export const CONNECTING = 0;
export const OPEN = 1;
export const CLOSED = 2;

export type ConnectionState = 'connecting' | 'live' | 'reconnecting';

export interface ChangeStreamOptions {
  url: string;
  queryClient: QueryClient;
  /** Reads the rows a notice names. */
  api: ApiClient;
  onStatus: (state: ConnectionState) => void;
  eventSourceFactory?: (url: string) => EventSourceLike;
  /** How long notices wait for company before the cache is invalidated. */
  coalesceMs?: number;
  /** The first wait before re-creating a closed source; doubles per attempt. */
  reconnectMs?: number;
}

/** The longest wait between re-creations of a closed source. */
const MAX_RECONNECT_MS = 30_000;

/**
 * The keys one change notice invalidates. An empty id list means every key of
 * the kind, except a list that `rowsFor` names: `refreshRows` keeps that list.
 */
export function invalidationsFor(notice: ChangeNotice): QueryKey[] {
  switch (notice.kind) {
    case 'project':
      return [keys.projects()];
    case 'worktree':
      // A diff has no notice of its own. The row moving is the nearest signal;
      // see docs/dev/orchestrator-ui.md, "The Changes tab".
      return [
        keys.worktrees(),
        ...(notice.ids.length === 0
          ? [keys.worktreeChanges.all()]
          : notice.ids.map((id) => keys.worktreeChanges.of(id))),
      ];
    case 'desk':
      return [keys.desk()];
    case 'host':
      return [keys.host()];
    case 'gateJob':
      return [keys.gateJobs()];
    case 'attention':
      return [keys.attention()];
    case 'task':
      return details(keys.tasks, notice.ids);
    case 'agent':
      return details(keys.agents, notice.ids);
    case 'document':
      return details(keys.documents, notice.ids);
    case 'comm':
      return details(keys.comms, notice.ids);
    case 'operation':
      if (notice.ids.length === 0) return [keys.operations.all()];
      return [keys.operations.list(), ...notice.ids.map((id) => keys.operations.log(id))];
  }
}

function details(
  resource: { details: () => QueryKey; detail: (id: string) => QueryKey },
  ids: string[],
): QueryKey[] {
  if (ids.length === 0) return [resource.details()];
  return ids.map((id) => resource.detail(id));
}

/** The kind whose list one notice patches, and the ids it names. */
export function rowsFor(notice: ChangeNotice): { kind: RowKind; ids: string[] } | null {
  switch (notice.kind) {
    case 'task':
    case 'agent':
    case 'document':
    case 'comm':
      return { kind: notice.kind, ids: notice.ids };
    default:
      return null;
  }
}

/**
 * Follow the server's change notices and invalidate what they name. A notice
 * of a kind with a list patches that list through `refreshRows`.
 *
 * Every connection opens with a `reset`, which invalidates everything: that
 * is the one answer to "what did I miss", on the first connect, after the
 * browser's own retry, and after a restart.
 *
 * The browser retries a dropped `EventSource` itself while `readyState` is
 * CONNECTING. Once it gives up (CLOSED), the stream makes a new one, with a
 * wait that doubles to 30 s. Returns the function that stops it all.
 */
export function startChangeStream(opts: ChangeStreamOptions): () => void {
  // With credentials: in dev the stream is on the orchestrator's own port, so
  // the sign-in cookie goes only if the request asks for it.
  const factory =
    opts.eventSourceFactory ??
    ((url) => new EventSource(url, { withCredentials: true }) as unknown as EventSourceLike);
  const coalesceMs = opts.coalesceMs ?? 150;
  const reconnectMs = opts.reconnectMs ?? 1000;
  const pending = new Map<string, QueryKey>();
  // The ids of each kind in this window. An empty set means the whole list.
  const pendingRows = new Map<RowKind, Set<string>>();
  const followUps = new Map<string, QueryKey>();
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let attempts = 0;
  let source: EventSourceLike | null = null;
  let stopped = false;

  // A success clears the invalidation, so a key fetching now gets one
  // follow-up when it settles. See docs/dev/orchestrator-ui.md, "The API".
  const invalidate = (id: string, queryKey: QueryKey) => {
    const fetching = opts.queryClient.isFetching({ queryKey }) > 0;
    const settled = opts.queryClient.invalidateQueries({ queryKey }, { cancelRefetch: false });
    if (!fetching || followUps.has(id)) return;
    followUps.set(id, queryKey);
    void settled.finally(() => {
      if (!followUps.delete(id)) return;
      void opts.queryClient.invalidateQueries({ queryKey }, { cancelRefetch: false });
    });
  };

  const flush = () => {
    flushTimer = null;
    const batch = [...pending];
    const rows = [...pendingRows];
    pending.clear();
    pendingRows.clear();
    marked('world.notice');
    for (const [id, queryKey] of batch) invalidate(id, queryKey);
    for (const [kind, ids] of rows) void refreshRows(opts.queryClient, opts.api, kind, [...ids]);
  };

  const queue = (notice: ChangeNotice) => {
    for (const queryKey of invalidationsFor(notice))
      pending.set(JSON.stringify(queryKey), queryKey);
    const rows = rowsFor(notice);
    if (rows) {
      const ids = pendingRows.get(rows.kind);
      if (rows.ids.length === 0) pendingRows.set(rows.kind, new Set());
      else if (!ids) pendingRows.set(rows.kind, new Set(rows.ids));
      else if (ids.size > 0) for (const id of rows.ids) ids.add(id);
    }
    if (!flushTimer) flushTimer = setTimeout(flush, coalesceMs);
  };

  const connect = () => {
    if (stopped) return;
    const s = factory(opts.url);
    source = s;
    s.onopen = () => {
      attempts = 0;
      opts.onStatus('live');
    };
    s.addEventListener('reset', () => {
      void opts.queryClient.invalidateQueries();
    });
    s.addEventListener('change', (event) => {
      try {
        queue(JSON.parse(event.data) as ChangeNotice);
      } catch {
        // A notice that is not JSON is a server bug; the next reset covers it.
      }
    });
    s.onerror = () => {
      if (stopped) return;
      opts.onStatus('reconnecting');
      if (s.readyState !== CLOSED) return;
      s.close();
      const wait = Math.min(reconnectMs * 2 ** attempts, MAX_RECONNECT_MS);
      attempts += 1;
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        connect();
      }, wait);
    };
  };

  opts.onStatus('connecting');
  connect();

  return () => {
    stopped = true;
    followUps.clear();
    if (flushTimer) clearTimeout(flushTimer);
    if (reconnectTimer) clearTimeout(reconnectTimer);
    source?.close();
  };
}
