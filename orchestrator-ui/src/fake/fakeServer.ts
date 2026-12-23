import type { AgentCost, Stage } from '../api/milestones';
import { groupMembers } from '../selectors/documents';
import { fakeFragments } from './fragments';
import { trackedAgents } from '../selectors/worktrees';
import { foremanOf } from '../selectors/agents';
import type { ApiClient } from '../api/http';
import type { ClientBody } from '../api/client';
import { PUSH_KINDS } from '../api/push';
import type { SystemBody } from '../api/system';
import type { AuthStatus } from '../api/auth';
import { createApiClient } from '../api/http';
import type { ChangeNotice, TaskEdit } from '../api/types';
import type { EventSourceLike } from '../live/changeStream';
import type { PermissionMode } from '../protocol/modes';
import { MODES } from '../protocol/modes';
import { isActionable } from '../protocol/phase';
import { buildEnded, doneStatuses, isTerminal } from '../protocol/entities';
import type { SocketLike } from '../live/socketLike';
import type { TranscriptEvent } from '../live/transcriptReducer';
import type { Attention } from '../protocol/attention';
import type { Document } from '../protocol/documents';
import type {
  Agent,
  ChangeComment,
  Comm,
  CommItem,
  CommUpdate,
  CodeTarget,
  DeskEntry,
  DocSection,
  FileDiff,
  FileExcerpt,
  FileGroup,
  GateJob,
  Host,
  MetricsSample,
  Operation,
  Project,
  Task,
  TaskMode,
  TaskStatus,
  Worktree,
  WorktreeChanges,
  WorktreeEnv,
} from '../protocol/entities';
import type { AgentId, TaskId } from '../protocol/ids';
import { ownerOf } from '../protocol/ids';
import type { Transcript, TranscriptItem } from '../protocol/transcript';
import { FakeEventSource } from './fakeEventSource';
import { FakeSocket } from './fakeSocket';
import { makeProject, makeWorktree } from './fixtures';
import {
  operationNumber,
  retryOperation,
  startOperation,
  type FakeFault,
  type FakeOperationSpec,
  type FakeStep,
} from './operations';

/**
 * The world the fake serves: its tables, keyed by id, with tasks and
 * documents whole so the detail routes have their prose.
 */
export interface FakeWorld {
  projects: Record<string, Project>;
  worktrees: Record<string, Worktree>;
  tasks: Record<string, Task>;
  agents: Record<AgentId, Agent>;
  documents: Record<string, Document>;
  /**
   * A stored document's earlier versions, oldest first, keyed by its id. The
   * world document is the latest. A document with no task has no store row.
   */
  earlierVersions: Record<string, Document[]>;
  /**
   * Documents a **Remote host** on older code serves: their detail has no
   * `ref`, `versions` or `fragments`.
   */
  olderHostDocuments: string[];
  attention: Record<string, Attention>;
  desk: Record<string, DeskEntry>;
  /** Each comm's `taskIds` and `queued` are derived from the tasks; see `deriveComms`. */
  comms: Record<string, Comm>;
  /** The agent host's reachability; `null` before the server's first poll settles. */
  host: Host | null;
  /** Whether the server keeps a **Perf log**. */
  perfLog: boolean;
  /** The gate jobs on the machine, as the server last read them from tangier. */
  gateJobs: Record<string, GateJob>;
  /** What `GET /api/system` answers: the install, not the world. */
  system: SystemBody;
  /**
   * What `GET /api/hosts/{name}/system` answers, per **Remote host** in
   * `host.remoteHosts`. A host with no entry answers `fakeSystem()`, kept here.
   */
  remoteSystems: Record<string, SystemBody>;
  /** What `GET /api/client` answers: where the browser is. */
  client: ClientBody;
  /** What `GET /api/auth/status` answers: this browser's sign-in. */
  auth: AuthStatus;
  /**
   * Each project's Linear issues for the current cycle. Not part of the world
   * the server polls -- the real one reads these straight from Linear -- but
   * the fake keeps them here so a test can say what the picker offers.
   */
  linearIssues: Record<string, { id: string; title: string; status: string }[]>;
  /**
   * Each agent's milestone ledger. Beside `linearIssues` and for the same
   * reason: the real server keeps these in its own table rather than in the
   * world it polls, and the route reads them from there.
   */
  milestones: Record<AgentId, Stage[]>;
  /**
   * Each worktree's changes and diffs, keyed by worktree id and then by rev.
   * Beside `milestones` for the same reason: the real server reads them from
   * git on each request rather than from the world it polls. An open worktree
   * with no entry reads as clean, with no commits ahead of `main`. `files`
   * holds the Rendered view's versions, by rev and then by path; a file with
   * none reads as binary. `tree` holds the text of each rev's other files, by
   * path. The All view lists them with the diff's paths; an excerpt reads
   * them, else the new side in `files`.
   */
  changes: Record<
    string,
    {
      changes: WorktreeChanges;
      diffs: Record<string, FileDiff[]>;
      /** Each rev's diff groups. A rev with none reads as one Other group, as with no config. */
      groups?: Record<string, FileGroup[]>;
      files?: Record<
        string,
        Record<string, { old: string | null; new: string | null; truncated?: boolean }>
      >;
      tree?: Record<string, Record<string, string>>;
      /**
       * What the language server answers for a name, by `<path>:<line>` of the
       * click, in every rev. A name with none has no definition. A file that
       * is not Python has no server.
       */
      definitions?: Record<string, CodeTarget[]>;
      /**
       * The uses of a name, keyed as `definitions`: a click at a key here is on the
       * definition. A key absent here is a click on a use.
       */
      references?: Record<string, { references: CodeTarget[]; more?: number }>;
    }
  >;
  /** The operations, running and ended. `fake/operations.ts` runs them on a timer. */
  operations: Record<string, Operation>;
  /** Each operation's log lines by step: a separate read, as on the server. */
  operationLogs: Record<string, Record<string, string[]>>;
  /**
   * Faults to plant, by `faultKey(kind, unit)`: the operation's last step, or
   * the step the fault names, fails with these words. The fake's stand-in for
   * git exiting non-zero.
   */
  operationFaults: Record<string, FakeFault>;
  /** The **Secret store**. Absent is an open store with no Secret: see `secretStoreOf`. */
  secretStore?: FakeSecretStore;
  /**
   * Each project's **Project docs**: its Doc sections and the text of each file of its `_main`,
   * by path. Beside `changes` for the same reason. A project with no entry has no docs.
   */
  projectDocs?: Record<string, { sections: DocSection[]; files: Record<string, string> }>;
}

/** The fake's **Secret store**, values and passphrase in the clear: a test reads them. */
export interface FakeSecretStore {
  exists: boolean;
  locked: boolean;
  /** Whether any passkey can unlock the store, and what it holds for this browser's passkey. */
  passkeyUnlock: boolean;
  thisPasskey: 'granted' | 'unlocks' | null;
  passphrase: string;
  secrets: { name: string; project: string | null; setAt: string; value: string }[];
}

/** The PRF salt of the fake's store, base64url: the bytes 0 to 31. */
export const FAKE_PRF_SALT = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8';

/** The state `GET /api/secret-store` answers with. */
function secretStoreState(store: FakeSecretStore) {
  const { exists, locked, passkeyUnlock, thisPasskey } = store;
  return { exists, locked, passkeyUnlock, thisPasskey };
}

/** The passphrase of the store the fake starts with. */
export const FAKE_PASSPHRASE = 'correct horse battery';

/** The world's store, made on first use as an open store with no Secret. */
export function secretStoreOf(world: FakeWorld): FakeSecretStore {
  return (world.secretStore ??= {
    exists: true,
    locked: false,
    passkeyUnlock: false,
    thisPasskey: null,
    passphrase: FAKE_PASSPHRASE,
    secrets: [],
  });
}

/** The install the fake reports. The seed's worktrees live under its `projectsDir`. */
export function fakeSystem(): SystemBody {
  return {
    version: { tag: 'v0.9.0', commit: '3f2a9c1e7b4d', dirty: false },
    home: '/Users/dev',
    configDir: '/Users/dev/.maelstrom',
    projectsDir: '/Users/dev/Projects',
    skillsDir: '/Users/dev/.maelstrom/plugins/maelstrom/skills',
    skills: ['mael', 'plan-task', 'planning', 'watch-pr'],
    practices: true,
    update: null,
    updateChannel: 'stable',
    canUpdate: true,
  };
}

/**
 * The routes the parent forwards to a named remote host. A copy of
 * `HOST_SCOPED_ROUTES` in `routes.py`: keep the two in step.
 */
const HOST_SCOPED_ROUTES = ['GET system', 'POST self/update', 'GET machine/metrics/stream'];

function remoteOnline(world: FakeWorld, name: string): boolean {
  return world.host?.remoteHosts.some((h) => h.name === name && h.online) ?? false;
}

function remoteSystem(world: FakeWorld, name: string): SystemBody {
  return (world.remoteSystems[name] ??= fakeSystem());
}

/** The parent's refusal of a host-scoped request, or `null` when it forwards it. */
function refuseHostScoped(world: FakeWorld, name: string, route: string): Reply | null {
  if (!world.host?.remoteHosts.some((h) => h.name === name))
    return error(404, 'unknown_id', `No remote host ${name}`);
  if (!HOST_SCOPED_ROUTES.includes(route))
    return error(404, 'unknown_id', `${route} is not served for a remote host`);
  if (!remoteOnline(world, name)) return error(502, 'unreachable', `${name} is offline`);
  return null;
}

export function emptyFakeWorld(): FakeWorld {
  return {
    linearIssues: {},
    milestones: {},
    changes: {},
    operations: {},
    operationLogs: {},
    operationFaults: {},
    projects: {},
    worktrees: {},
    tasks: {},
    agents: {},
    documents: {},
    earlierVersions: {},
    olderHostDocuments: [],
    attention: {},
    desk: {},
    comms: {},
    gateJobs: {},
    system: fakeSystem(),
    remoteSystems: {},
    client: { local: true, host: '' },
    perfLog: false,
    auth: { state: 'signed_in', label: 'Chrome on macOS' },
    host: {
      id: 'agent-host',
      name: 'monolith',
      idPrefix: '',
      reachable: true,
      since: '2026-06-11T09:00:00Z',
      socket: '',
      usage: null,
      codexUsage: null,
      remoteHosts: [],
      cmux: null,
      ssh: false,
    },
  };
}

export interface Refusal {
  status: number;
  code: string;
  message?: string;
  /** Fields the refusal carries beside its code and message, as the server's do. */
  [field: string]: unknown;
}

export interface FakeRequest {
  method: string;
  path: string;
  body: unknown;
}

/**
 * The orchestrator server, faked at the wire: a `fetch` that answers the
 * routes from `world`, an `EventSource` factory whose sources open at once,
 * and a `WebSocket` factory whose sockets open with a transcript snapshot.
 * A command changes the world the way the server would and sends the
 * notices; the test moves the world itself with `change`, `append` and
 * `patch`; `refuse` makes a route fail; `dropStream` and `dropSockets` drop
 * connections the way the browser reports a drop.
 */
export interface FakeServer {
  world: FakeWorld;
  transcripts: Record<AgentId, Transcript>;
  requests: FakeRequest[];
  /** Agents whose host refuses a relayed message, each with the host's words. */
  hostRefuses: Record<AgentId, string>;
  sources: FakeEventSource[];
  /** Every socket opened so far, closed ones included. */
  sockets: FakeSocket[];
  /** The machine metrics history a metrics socket opens with. */
  metrics: MetricsSample[];
  /** A remote host's own history, by name. A host with none opens with `metrics`. */
  hostMetrics: Record<string, MetricsSample[]>;
  api: ApiClient;
  fetch: typeof fetch;
  eventSourceFactory: (url: string) => EventSourceLike;
  webSocketFactory: (path: string) => SocketLike;
  /** What a GET of `path` answers right now, parsed. Throws on a refusal. */
  read(path: string): unknown;
  /** Mutate the world, then send `notice` on every open stream. */
  change(notice: ChangeNotice, mutate?: (world: FakeWorld) => void): void;
  /** Add an item to an agent's transcript and send the frame on its open sockets. */
  append(agentId: AgentId, item: TranscriptItem): void;
  /** Patch an item and send the frame. */
  patch(agentId: AgentId, itemId: string, patch: Partial<TranscriptItem>): void;
  /** Set a partial message's text and send the partial, which takes no seq. */
  partial(agentId: AgentId, itemId: string, markdown: string): void;
  /**
   * Replace an agent's transcript and send a snapshot, as a lagging reconnect
   * does. `keep` is how many of the newest items survive; `dropFront` drops
   * that many of the oldest first, the way the host's own cap does.
   */
  resnapshot(agentId: AgentId, keep: number, opts?: { dropFront?: number }): void;
  refuse(route: RegExp, error: Refusal): void;
  /** Forget every refusal. */
  allow(): void;
  /** Hold every request but the sign-in until `release`, so a test can see the loading state. */
  hold(): void;
  release(): void;
  /** Drop every open stream; `how` says whether the browser is still retrying. */
  dropStream(how?: 'connecting' | 'closed'): void;
  /** Open every stream that is not open yet, with `epoch`. */
  openStreams(epoch?: string): void;
  /** Drop every open socket on `agentId` (every agent with none), as a network drop would. */
  dropSockets(agentId?: AgentId): void;
  /** How long each step of an operation takes. */
  stepMs: number;
  /**
   * **Voice mode**: whether a speech provider is set up, and what the next
   * clip transcribes to. The speech of a text is the text's own bytes.
   */
  voice: { available: boolean; transcript: string };
  /**
   * **Push notifications**: the VAPID key, each **Push device**'s kinds by
   * device id, and the status a test push answers with.
   */
  push: { key: string; devices: Record<string, string[]>; testStatus: number };
}

export interface FakeServerOptions {
  world?: FakeWorld;
  transcripts?: Record<AgentId, Transcript>;
  metrics?: MetricsSample[];
  hostMetrics?: Record<string, MetricsSample[]>;
  autoOpen?: boolean;
  /** How long each operation step takes; a test makes it short. */
  stepMs?: number;
}

const METRICS_STREAM = '/api/machine/metrics/stream';
/** A remote host's metrics stream, as the parent forwards it. */
const HOST_METRICS_STREAM = /^\/api\/hosts\/([^/]+)\/machine\/metrics\/stream$/;
/** A **Push device**'s route: `/api/push/devices/{id}`. */
const PUSH_DEVICE = /^\/api\/push\/devices\/([^/]+)$/;
/** A VAPID public key's shape: an uncompressed P-256 point, base64url. Not a real key. */
const FAKE_PUSH_KEY = `B${'A'.repeat(86)}`;
/** A host-scoped route: `/api/hosts/{name}/{rest}`. */
const HOST_SCOPED = /^\/api\/hosts\/([^/]+)\/(.+)$/;

export function createFakeServer(opts: FakeServerOptions = {}): FakeServer {
  const autoOpen = opts.autoOpen ?? true;
  const requests: FakeRequest[] = [];
  const sources: FakeEventSource[] = [];
  const sockets: FakeSocket[] = [];
  const seqs: Record<AgentId, number> = {};
  /** Every frame sent per agent, so a socket that comes back with a cursor gets a replay. */
  const frames: Record<AgentId, { seq: number; event: TranscriptEvent }[]> = {};
  const refusals: { route: RegExp; error: Refusal }[] = [];
  let held: Promise<void> | null = null;
  let release: (() => void) | null = null;
  let nextId = 1;

  const openSockets = (agentId: AgentId) =>
    sockets.filter((socket) => socket.agentId === agentId && !socket.closed && socket.opened);
  const transcriptOf = (agentId: AgentId): Transcript =>
    server.transcripts[agentId] ?? { agentId, items: [], truncatedBefore: false };

  const fetchImpl: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    // The sign-in is not the world: a held server still answers it, so the
    // app gets as far as its loading state.
    if (held && !url.includes('/api/auth/')) await held;
    const method = init?.method ?? 'GET';
    const path = url.replace(/^https?:\/\/[^/]+/, '');
    const body =
      init?.body instanceof FormData
        ? // The file part stays a Blob: a test asserts its name and size,
          // never its bytes. The real server renames it — the extension comes
          // from the magic bytes and the stem is de-duped on disk — so a test
          // must not assume the name it sent comes back.
          Object.fromEntries(init.body.entries())
        : typeof init?.body === 'string'
          ? JSON.parse(init.body)
          : undefined;
    requests.push({ method, path, body });
    const refusal = refusals.find((r) => r.route.test(`${method} ${path}`));
    if (refusal) {
      const { status, code, message, ...detail } = refusal.error;
      return json(status, { error: { code, message: message ?? code, ...detail } });
    }
    // Speech is bytes, not JSON: the audio of a text is the text, so a fake
    // player can say what it read.
    if (method === 'POST' && path === '/api/voice/speech' && server.voice.available) {
      const text = String((body as { text?: unknown } | undefined)?.text ?? '');
      if (!text.trim())
        return json(400, { error: { code: 'invalid', message: 'Speech needs a text' } });
      // The real route's spend guard, so a client that sends more is caught here too.
      if (text.length > 4000)
        return json(400, { error: { code: 'invalid', message: 'text is too long' } });
      return new Response(text, { status: 200, headers: { 'Content-Type': 'audio/mpeg' } });
    }
    const reply =
      method === 'GET' ? read(path, server) : command(method, path, body, server, () => nextId++);
    return json(reply.status, reply.body);
  };

  const emitTranscript = (event: TranscriptEvent) => {
    const seq = (seqs[event.agentId] = (seqs[event.agentId] ?? 0) + 1);
    (frames[event.agentId] ??= []).push({ seq, event });
    for (const socket of openSockets(event.agentId)) socket.receive({ seq, event });
  };

  const world = opts.world ?? emptyFakeWorld();
  // A seed names a link on the task alone, as the notebook stores it.
  deriveComms(world);
  const server: FakeServer = {
    world,
    transcripts: opts.transcripts ?? {},
    stepMs: opts.stepMs ?? 1000,
    voice: { available: true, transcript: '' },
    push: { key: FAKE_PUSH_KEY, devices: {}, testStatus: 201 },
    requests,
    hostRefuses: {},
    sources,
    sockets,
    metrics: opts.metrics ?? [],
    hostMetrics: opts.hostMetrics ?? {},
    api: createApiClient({ fetch: fetchImpl }),
    fetch: fetchImpl,
    read(path) {
      const reply = read(path, server);
      if (reply.status >= 400) throw new Error(`GET ${path}: ${reply.status}`);
      return reply.body;
    },
    eventSourceFactory: (url) => {
      const source = new FakeEventSource(url);
      sources.push(source);
      // Deferred: the stream assigns its handlers after it has the source. A
      // held server holds the stream's open too, as it holds every reply.
      if (autoOpen) {
        const open = () => source.readyState === FakeEventSource.CONNECTING && source.open();
        if (held) void held.then(open);
        else queueMicrotask(open);
      }
      return source;
    },
    webSocketFactory: (path) => {
      const socket = new FakeSocket(path);
      sockets.push(socket);
      queueMicrotask(() => {
        if (socket.closed) return;
        const hostMetrics = HOST_METRICS_STREAM.exec(path);
        if (hostMetrics && !remoteOnline(server.world, hostMetrics[1]!)) {
          socket.serverClose(1011);
          return;
        }
        if (path === METRICS_STREAM || hostMetrics) {
          socket.opened = true;
          socket.open();
          const samples = (hostMetrics && server.hostMetrics[hostMetrics[1]!]) || server.metrics;
          socket.receive({ type: 'metrics.snapshot', samples });
          return;
        }
        const agentId = socket.agentId;
        if (!server.world.agents[agentId]) {
          socket.serverClose(4404);
          return;
        }
        socket.opened = true;
        socket.open();
        const seq = seqs[agentId] ?? 0;
        const from = socket.from;
        // As the server does: a cursor inside what was sent replays the rest,
        // anything else gets the snapshot.
        if (from !== null && from <= seq) {
          socket.receive({
            type: 'transcript.replay',
            seq,
            frames: (frames[agentId] ?? []).filter((f) => f.seq > from),
          });
          return;
        }
        const transcript = transcriptOf(agentId);
        socket.receive({
          type: 'transcript.snapshot',
          seq,
          items: transcript.items,
          truncatedBefore: transcript.truncatedBefore,
        });
      });
      return socket;
    },
    change(notice, mutate) {
      mutate?.(server.world);
      for (const source of sources) {
        if (source.readyState === FakeEventSource.OPEN) source.emit('change', notice);
      }
    },
    append(agentId, item) {
      const transcript = transcriptOf(agentId);
      server.transcripts[agentId] = { ...transcript, items: [...transcript.items, item] };
      emitTranscript({ type: 'transcript.append', agentId, item });
    },
    patch(agentId, itemId, patch) {
      const transcript = transcriptOf(agentId);
      server.transcripts[agentId] = {
        ...transcript,
        items: transcript.items.map((i) =>
          i.id === itemId ? ({ ...i, ...patch } as TranscriptItem) : i,
        ),
      };
      emitTranscript({ type: 'transcript.update', agentId, itemId, patch });
    },
    partial(agentId, itemId, markdown) {
      const transcript = transcriptOf(agentId);
      server.transcripts[agentId] = {
        ...transcript,
        items: transcript.items.map((i) =>
          i.id === itemId && i.type === 'message' && i.partial ? { ...i, markdown } : i,
        ),
      };
      for (const socket of openSockets(agentId)) {
        socket.receive({ type: 'transcript.partial', agentId, itemId, markdown });
      }
    },
    resnapshot(agentId, keep, { dropFront = 0 } = {}) {
      const transcript = transcriptOf(agentId);
      // Front first, so `dropFront` models the host's cap and `keep` models
      // the window the reconnect comes back with.
      const kept = transcript.items.slice(dropFront).slice(-keep);
      const truncatedBefore = transcript.truncatedBefore || kept.length < transcript.items.length;
      server.transcripts[agentId] = { ...transcript, items: kept, truncatedBefore };
      // A snapshot is not a frame: it carries no event and does not advance
      // the seq, so a socket that reconnects after it still replays correctly.
      const seq = seqs[agentId] ?? 0;
      for (const socket of openSockets(agentId)) {
        socket.receive({ type: 'transcript.snapshot', seq, items: kept, truncatedBefore });
      }
    },
    refuse(route, error) {
      refusals.push({ route, error });
    },
    allow() {
      refusals.length = 0;
    },
    hold() {
      if (held) return;
      held = new Promise<void>((resolve) => {
        release = resolve;
      });
    },
    release() {
      release?.();
      held = null;
      release = null;
    },
    dropStream(how = 'connecting') {
      for (const source of sources) {
        if (source.readyState === FakeEventSource.OPEN) source.fail(how);
      }
    },
    openStreams(epoch = 'e1') {
      for (const source of sources) {
        if (source.readyState !== FakeEventSource.OPEN) source.open(epoch);
      }
    },
    dropSockets(agentId) {
      for (const socket of sockets) {
        if (!socket.closed && (agentId === undefined || socket.agentId === agentId)) {
          socket.serverClose(1006);
        }
      }
    },
  };
  return server;
}

// -- replies --

interface Reply {
  status: number;
  body: unknown;
}

const ok = (body: unknown): Reply => ({ status: 200, body });
const error = (status: number, code: string, message: string): Reply => ({
  status,
  body: { error: { code, message } },
});
const notFound = (what: string): Reply => error(404, 'unknown_id', `No ${what}`);

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/**
 * Re-derive every comm's `taskIds` and `queued` from the tasks, as the server does on each
 * apply. Returns the ids of the comms that moved.
 */
function deriveComms(world: FakeWorld): string[] {
  const linked: Record<string, TaskId[]> = {};
  for (const task of Object.values(world.tasks)) {
    for (const id of task.comms) (linked[id] ??= []).push(task.id);
  }
  const moved: string[] = [];
  for (const comm of Object.values(world.comms)) {
    const taskIds = (linked[comm.id] ?? []).sort();
    const queued = commQueue(world, comm, taskIds);
    if (JSON.stringify([taskIds, queued]) === JSON.stringify([comm.taskIds, comm.queued])) {
      continue;
    }
    world.comms[comm.id] = { ...comm, taskIds, queued };
    moved.push(comm.id);
  }
  return moved;
}

/**
 * The steps of `taskIds` no update of `comm` holds, as `comms.queue` reads them. The fake keeps
 * no step rows, so a task's steps are read off its landing: `done`, `merged` past done, and
 * each env that has landed.
 */
function commQueue(world: FakeWorld, comm: Comm, taskIds: TaskId[]): CommItem[] {
  if (comm.closedAt) return [];
  const held = new Set(comm.updates.flatMap((u) => u.items.map((i) => `${i.taskId} ${i.step}`)));
  return taskIds.flatMap((taskId) => {
    const landing = world.tasks[taskId]?.landing;
    if (!landing) return [];
    const steps = ['done'];
    if (landing.status !== 'done') steps.push('merged');
    for (const [env, state] of Object.entries(landing.envs)) {
      if (state === 'landed') steps.push(env);
    }
    return steps.filter((step) => !held.has(`${taskId} ${step}`)).map((step) => ({ taskId, step }));
  });
}

/** The landing steps in order, as `STEPS` in `landing_store.py`. */
const STEPS = ['done', 'merged', 'uat', 'live'];

/** One bullet per task, at its furthest step, as `comms.update_content` writes it. */
function updateContent(world: FakeWorld, items: CommItem[]): string {
  const furthest = new Map<TaskId, string>();
  for (const item of items) {
    const known = furthest.get(item.taskId);
    if (known === undefined || STEPS.indexOf(item.step) > STEPS.indexOf(known)) {
      furthest.set(item.taskId, item.step);
    }
  }
  return [...furthest]
    .map(([taskId, step]) => `- ${world.tasks[taskId]?.title ?? taskId} — ${step}`)
    .join('\n');
}

/**
 * Re-read `actionable` on `id` and its followers, as the server reads it fresh from the
 * notebook, and return the other ids it moved. Only these tasks: a scenario sets the flag by
 * hand on others.
 */
function refreshActionable(world: FakeWorld, id: string): string[] {
  const moved: string[] = [];
  for (const t of Object.values(world.tasks)) {
    if (t.id !== id && !t.follows.includes(id)) continue;
    const actionable = isActionable(t, world.tasks);
    if (actionable === t.actionable) continue;
    world.tasks[t.id] = { ...t, actionable };
    if (t.id !== id) moved.push(t.id);
  }
  return moved;
}

/**
 * Whether `goal` is reachable by walking `follows` from `starts`. Mirrors
 * `_reaches` in `validate.py`, so the fake refuses a cycle the same way.
 */
function reaches(world: FakeWorld, starts: string[], goal: string): boolean {
  const seen = new Set<string>();
  const queue = [...starts];
  while (queue.length > 0) {
    const current = queue.pop()!;
    if (current === goal) return true;
    if (seen.has(current)) continue;
    seen.add(current);
    queue.push(...(world.tasks[current]?.follows ?? []));
  }
  return false;
}

function omit<T extends object>(value: T, ...names: (keyof T)[]): Partial<T> {
  const copy: Partial<T> = { ...value };
  for (const name of names) delete copy[name];
  return copy;
}

/**
 * The report the milestones route serves, built from a ledger.
 *
 * `total_tokens` is the last stage's, as `agent_cost._agent_cost` takes it.
 * The own/subagent split and the dollar figure come from the ledger row's
 * cumulative fields, which `Stage` does not carry, so they stand at 0: the
 * card reads neither. Widen this before asserting on them.
 */
function agentCost(agentId: string, stages: Stage[]): AgentCost {
  return {
    agent_id: agentId,
    own_tokens: 0,
    subagent_tokens: 0,
    total_tokens: stages.at(-1)?.total_tokens ?? 0,
    cost_usd: 0,
    cost_is_parent_only: true,
    stages,
  };
}

/** A new project's `_main`: clean, on `main`, under the projects dir. */
function mainCheckout(project: string, id: string, projectsDir: string): Worktree {
  return makeWorktree({
    id,
    project,
    nato: '_main',
    path: `${projectsDir}/${project}/_main`,
    branch: 'main',
  });
}

// -- reads --

function read(path: string, server: FakeServer): Reply {
  const { world, transcripts } = server;
  const [pathname, query = ''] = path.split('?') as [string, string?];
  const params = new URLSearchParams(query);
  if (pathname === '/api/projects') return ok({ projects: Object.values(world.projects) });
  if (pathname === '/api/voice') return ok({ available: server.voice.available });
  if (pathname === '/api/push/key') return ok({ key: server.push.key });
  const pushDevice = PUSH_DEVICE.exec(pathname);
  if (pushDevice) {
    const kinds = server.push.devices[decodeURIComponent(pushDevice[1]!)];
    return kinds ? ok({ kinds }) : error(404, 'unknown_id', 'This device has no subscription');
  }
  if (pathname === '/api/worktrees') return ok({ worktrees: Object.values(world.worktrees) });
  const docs = /^\/api\/projects\/([^/]+)\/docs(\/file)?$/.exec(pathname);
  if (docs) {
    const project = decodeURIComponent(docs[1]!);
    if (!world.projects[project]) return notFound(`project ${project}`);
    const entry = world.projectDocs?.[project] ?? { sections: [], files: {} };
    if (!docs[2]) return ok({ sections: entry.sections });
    const path = params.get('path') ?? '';
    const text = entry.files[path];
    return text === undefined
      ? notFound(`file ${path} on main`)
      : ok({ path, text, truncated: false });
  }
  if (pathname === '/api/operations') {
    const limit = Number(params.get('limit') ?? 0);
    // By start, then number, as the server sorts.
    const ops = Object.values(world.operations).sort(
      (a, b) =>
        b.startedAt.localeCompare(a.startedAt) || operationNumber(b.id) - operationNumber(a.id),
    );
    return ok({ operations: limit > 0 ? ops.slice(0, limit) : ops });
  }
  const opLog = pathname.match(/^\/api\/operations\/([^/]+)\/log$/);
  if (opLog) {
    const id = decodeURIComponent(opLog[1]!);
    const op = world.operations[id];
    if (!op) return notFound(`operation ${id}`);
    const lines = world.operationLogs[id] ?? {};
    return ok({
      operationId: id,
      steps: op.steps.map((s) => ({ name: s.name, lines: lines[s.name] ?? [] })),
    });
  }
  const wt = pathname.match(
    /^\/api\/worktrees\/([^/]+)\/(changes|diff|file|tree|excerpt|definition)$/,
  );
  if (wt) {
    const id = decodeURIComponent(wt[1]!);
    if (!world.worktrees[id] || world.worktrees[id]!.isClosed) {
      return notFound(`open worktree ${id}`);
    }
    const entry = world.changes[id] ?? {
      changes: { dirtyFiles: [], commits: [] },
      diffs: {},
    };
    if (wt[2] === 'changes') return ok(entry.changes);
    const rev = params.get('rev') ?? '';
    const known =
      rev === 'uncommitted' || rev === 'branch' || entry.changes.commits.some((c) => c.sha === rev);
    if (!known) return notFound(`rev ${rev} on this branch`);
    if (wt[2] === 'file') {
      const path = params.get('path') ?? '';
      const versions = entry.files?.[rev]?.[path] ?? { old: null, new: null };
      return ok({ rev, path, truncated: false, ...versions });
    }
    const files = entry.diffs[rev] ?? [];
    const tree = entry.tree?.[rev] ?? {};
    if (wt[2] === 'tree') {
      const changed = files.filter((f) => f.status !== 'deleted').map((f) => f.path);
      return ok({ rev, paths: [...new Set([...Object.keys(tree), ...changed])].sort() });
    }
    if (wt[2] === 'definition') {
      const path = params.get('path') ?? '';
      if (!path.endsWith('.py'))
        return ok({ rev, targets: [], references: null, reason: 'no_server' });
      const key = `${path}:${params.get('line')}`;
      const targets = entry.definitions?.[key] ?? [];
      const used = entry.references?.[key];
      const reason = !targets.length
        ? 'no_definition'
        : used && !used.references.length
          ? 'no_references'
          : 'ok';
      return ok({
        rev,
        targets,
        references: used?.references ?? null,
        ...(used?.more ? { moreReferences: used.more } : {}),
        reason,
      });
    }
    if (wt[2] === 'excerpt') {
      const path = params.get('path') ?? '';
      const versions = entry.files?.[rev]?.[path];
      // A changed file with no new text is binary: it exists, but has no lines.
      const text = tree[path] ?? versions?.new ?? (versions ? '' : null);
      if (text === null) return notFound(`file ${path} at ${rev}`);
      return ok(excerptOf(rev, path, text, params.get('start'), params.get('end')));
    }
    const other = files.length
      ? [{ name: 'Other', collapsed: false, paths: files.map((f) => f.path) }]
      : [];
    return ok({ rev, groups: entry.groups?.[rev] ?? other, files });
  }
  if (pathname === '/api/tasks') {
    const tasks = Object.values(world.tasks).map((task) => omit(task, 'content', 'log'));
    return ok({ tasks, version: 'fake' });
  }
  // The wire id is `<project>/<notebookId>`, two segments; the seed world's
  // bare ids are one. Either way the rest of the path is the id.
  let m = pathname.match(/^\/api\/tasks\/(.+)$/);
  if (m) {
    const task = world.tasks[m[1]!];
    if (!task) return notFound(`task ${m[1]}`);
    // The server's `attachment_urls`, for the token form the UI writes.
    const displayContent = task.content.replaceAll(
      ']({{MAEL_TASK_DIR}}/images/',
      `](/api/attachments/${task.project}/`,
    );
    return ok({ ...task, displayContent });
  }
  if (pathname === '/api/linear/issues') {
    const project = params.get('project') ?? '';
    if (!world.projects[project]) return notFound(`project ${project}`);
    if (!world.projects[project]!.hasLinear) {
      return error(400, 'invalid', `${project} names no Linear team`);
    }
    return ok({ issues: world.linearIssues[project] ?? [] });
  }
  if (pathname === '/api/agents') return ok({ agents: Object.values(world.agents) });
  m = pathname.match(/^\/api\/agents\/([^/]+)\/transcript$/);
  if (m) {
    const agentId = m[1]!;
    if (!world.agents[agentId]) return notFound(`agent ${agentId}`);
    const transcript = transcripts[agentId] ?? { items: [], truncatedBefore: false };
    return ok({ agentId, items: transcript.items, truncatedBefore: transcript.truncatedBefore });
  }
  m = pathname.match(/^\/api\/agents\/([^/]+)\/milestones$/);
  if (m) {
    // No unknown-agent guard, matching the route: an empty ledger is not an
    // unknown agent, so any id gets the report with no stages.
    const agentId = m[1]!;
    return ok(agentCost(agentId, world.milestones[agentId] ?? []));
  }
  m = pathname.match(/^\/api\/agents\/([^/]+)$/);
  if (m) {
    const agent = world.agents[m[1]!];
    if (!agent) return notFound(`agent ${m[1]}`);
    const pendingRequests = agent.pendingRequestIds.flatMap((rid) => {
      const item = transcripts[agent.id]?.items.find(
        (i) => 'requestId' in i && i.requestId === rid,
      );
      return item ? [item] : [];
    });
    return ok({ ...agent, pendingRequests });
  }
  if (pathname === '/api/attention') {
    const open = params.get('open');
    const items = Object.values(world.attention).filter((a) => !open || a.clearedAt === null);
    return ok({ attention: items });
  }
  if (pathname === '/api/documents') {
    return ok({ documents: Object.values(world.documents).map((doc) => omit(doc, 'markdown')) });
  }
  m = pathname.match(/^\/api\/documents\/([^/]+)$/);
  if (m) {
    const doc = world.documents[m[1]!];
    if (!doc) return notFound(`document ${m[1]}`);
    return documentDetail(world, doc, params.get('version'));
  }
  if (pathname === '/api/desk') return ok({ desk: Object.values(world.desk) });
  if (pathname === '/api/comms') return ok({ comms: Object.values(world.comms) });
  m = pathname.match(/^\/api\/comms\/([^/]+)$/);
  if (m) {
    const comm = world.comms[m[1]!];
    return comm ? ok(comm) : notFound(`comm ${m[1]}`);
  }
  if (pathname === '/api/host') return ok({ host: world.host, perfLog: world.perfLog });
  if (pathname === '/api/system') return ok(world.system);
  const scoped = HOST_SCOPED.exec(pathname);
  // The metrics route is a socket: a plain GET of it gets no system body.
  if (scoped && scoped[2] === 'system') {
    const refused = refuseHostScoped(world, scoped[1]!, 'GET system');
    if (refused) return refused;
    return ok(remoteSystem(world, scoped[1]!));
  }
  if (pathname === '/api/client') return ok(world.client);
  if (pathname === '/api/auth/status') return ok(world.auth);
  if (pathname === '/api/secret-store') {
    return ok(secretStoreState(secretStoreOf(world)));
  }
  if (pathname === '/api/secrets') {
    const store = secretStoreOf(world);
    return ok({
      locked: store.locked,
      secrets: store.secrets.map(({ name, project, setAt }) => ({ name, project, setAt })),
    });
  }
  if (pathname === '/api/gate-jobs') return ok({ gateJobs: Object.values(world.gateJobs) });
  return error(404, 'unknown_id', `No route GET ${pathname}`);
}

/**
 * `GET /api/documents/{id}[?version=<n>]`, as `Orchestrator.document_detail`
 * answers it.
 */
function documentDetail(world: FakeWorld, doc: Document, version: string | null): Reply {
  if (world.olderHostDocuments.includes(doc.id)) return ok(doc);
  if (!doc.taskId) {
    if (version !== null) return notFound(`document ${doc.id} version ${version}`);
    return ok({ ...doc, ref: null, versions: [], fragments: [] });
  }
  const all = [...(world.earlierVersions[doc.id] ?? []), doc];
  const shown = version === null ? doc : all.find((d) => d.version === Number(version));
  if (!shown) return notFound(`document ${doc.id} version ${version}`);
  const [project, taskId] = doc.taskId.includes('/') ? doc.taskId.split('/', 2) : ['', doc.taskId];
  const name = doc.source.type === 'stored' ? doc.source.name : doc.kind;
  return ok({
    // Links and archived belong to the document, not to one version.
    ...shown,
    links: doc.links,
    archived: doc.archived,
    ref: `${project}:${taskId}:${name}`,
    versions: all.map((d) => ({
      version: d.version,
      title: d.title,
      createdAt: '2026-11-12T09:00:00Z',
      reviewStatus: d.status,
    })),
    fragments: fakeFragments(doc.markdown),
  });
}

// -- commands --

const NOT_IMPLEMENTED = [/^POST \/api\/shaping$/];

/** The wait tables, mirroring `orchestrator/validate.py`. */
const WAIT_FOR_ACTION: Record<string, readonly string[]> = {
  approve: ['permission_request', 'plan_review'],
  deny: ['permission_request', 'plan_review', 'question'],
  answer: ['question'],
};

const WAIT_NAMES: Record<string, string> = {
  permission_request: 'a permission',
  plan_review: 'a plan review',
  question: 'a question',
};

const waitName = (kind: string) => WAIT_NAMES[kind] ?? kind;

/** The worktree command vocabularies, mirroring `orchestrator/validate.py`. */
const SYNC_MODES: readonly string[] = ['plain', 'squash'];
const ENV_ACTIONS: readonly string[] = ['start', 'stop', 'restart'];
/** What an environment operation reads, by action: while it runs, and once done. */
const ENV_WORDS: Record<string, [string, string]> = {
  start: ['Starting', 'Started'],
  stop: ['Stopping', 'Stopped'],
  restart: ['Restarting', 'Restarted'],
};

/**
 * The environment after an env call. A named service flips alone. A whole
 * start runs every core service; a whole stop stops every service.
 */
function actOnEnv(env: WorktreeEnv, action: string, service: string | undefined): WorktreeEnv {
  if (service !== undefined) {
    return {
      ...env,
      services: env.services.map((s) =>
        s.name === service ? { ...s, running: action !== 'stop' } : s,
      ),
    };
  }
  // A stop, and so a restart, takes the optional services down too.
  const up = action !== 'stop';
  return {
    state: up ? 'running' : 'stopped',
    services: env.services.map((s) => ({
      ...s,
      running: s.optional ? action === 'start' && s.running : up,
    })),
  };
}

/** How a wait reads in `waitingOn`, the way the normaliser summarises it. */
function summaryOf(item: TranscriptItem): string {
  if (item.type === 'question') return item.questions[0]?.question ?? '';
  if (item.type === 'permission_request') return item.description || item.tool;
  if (item.type === 'plan_review') return 'Plan awaiting review';
  return '';
}

/**
 * The **Secret store** routes, as `secret_routes.py` answers them. An unlock clears the
 * **Unlock prompt**, and starts nothing. A reveal takes any assertion: a test stubs the browser.
 */
function secretCommand(
  method: string,
  pathname: string,
  path: string,
  b: Record<string, unknown>,
  server: FakeServer,
): Reply | null {
  const store = secretStoreOf(server.world);
  const project = (raw: unknown) => (typeof raw === 'string' && raw ? raw : null);
  const locked = () =>
    error(
      409,
      'secret_store_locked',
      'The Secret store is locked. Unlock it with `mael secret unlock`.',
    );
  // An unlock, by passphrase or by passkey, clears each open Unlock prompt.
  const unlocked = () => {
    store.locked = false;
    const open = Object.values(server.world.attention).filter(
      (a) => a.kind === 'secret_unlock' && a.clearedAt === null,
    );
    if (open.length) {
      server.change({ kind: 'attention', ids: open.map((a) => a.id) }, (w) => {
        for (const a of open) w.attention[a.id] = { ...a, clearedAt: new Date().toISOString() };
      });
    }
    return ok(secretStoreState(store));
  };
  if (method === 'POST' && pathname === '/api/secret-store/unlock') {
    const passphrase = typeof b.passphrase === 'string' ? b.passphrase : '';
    if (!passphrase) return error(400, 'invalid', 'A passphrase must not be empty.');
    if (b.create === true) {
      if (store.exists) return error(400, 'invalid', 'The Secret store exists already.');
      store.exists = true;
      store.passphrase = passphrase;
    } else if (!store.exists) {
      return error(400, 'invalid', 'There is no Secret store yet.');
    } else if (passphrase !== store.passphrase) {
      return error(403, 'wrong_passphrase', 'That passphrase does not open the Secret store.');
    }
    return unlocked();
  }
  const passkey = pathname.match(/^\/api\/secret-store\/passkey\/(finish|unlock)(\/options)?$/);
  if (method === 'POST' && passkey) {
    const [, step, options] = passkey;
    if (options) {
      return ok({
        challenge: `fake-${step}`,
        rpId: 'localhost',
        extensions: { prf: { eval: { first: FAKE_PRF_SALT } } },
      });
    }
    if (typeof b.prf !== 'string') {
      return error(
        400,
        'invalid',
        'This passkey cannot unlock the Secret store. Use the passphrase.',
      );
    }
    if (step === 'unlock') return unlocked();
    store.passkeyUnlock = true;
    store.thisPasskey = 'unlocks';
    return ok(secretStoreState(store));
  }
  const m = pathname.match(/^\/api\/secrets\/([^/]+)(\/reveal(\/options)?)?$/);
  if (!m) return null;
  const name = decodeURIComponent(m[1]!);
  const [, , reveal, options] = m;
  if (method === 'POST' && options) return ok({ challenge: 'fake-reveal', rpId: 'localhost' });
  if (store.locked) return locked();
  if (method === 'POST' && reveal) {
    const scope = project(b.project);
    const found = store.secrets.find((s) => s.name === name && s.project === scope);
    return found ? ok({ name, project: scope, value: found.value }) : notFound(`Secret ${name}`);
  }
  if (method === 'PUT') {
    const scope = project(b.project);
    const value = typeof b.value === 'string' ? b.value : '';
    if (!value) return error(400, 'invalid', "A Secret's value must not be empty.");
    const row = { name, project: scope, setAt: new Date().toISOString(), value };
    store.secrets = [
      ...store.secrets.filter((s) => !(s.name === name && s.project === scope)),
      row,
    ];
    return ok({ name, project: scope, setAt: row.setAt });
  }
  if (method === 'DELETE') {
    const scope = project(new URLSearchParams(path.split('?')[1] ?? '').get('project'));
    const before = store.secrets.length;
    store.secrets = store.secrets.filter((s) => !(s.name === name && s.project === scope));
    return store.secrets.length < before ? ok({}) : notFound(`Secret ${name}`);
  }
  return null;
}

/**
 * A command route, with the consequences the real server's world would
 * show: the notices it raises, the agent it moves, the item it patches.
 */
function command(
  method: string,
  path: string,
  body: unknown,
  server: FakeServer,
  mint: () => number,
): Reply {
  const [pathname] = path.split('?') as [string];
  const key = `${method} ${pathname}`;
  if (NOT_IMPLEMENTED.some((r) => r.test(key))) {
    return error(501, 'not_implemented', `${key} is not implemented yet`);
  }
  const b = (body ?? {}) as Record<string, unknown>;
  const str = (name: string) => (b[name] === undefined ? undefined : String(b[name]));
  const { world } = server;
  const now = () => new Date().toISOString();

  // The passkey ceremonies, with options no authenticator would accept: a
  // test stubs the browser half. A new passkey waits for the host, as on the
  // server; a test verifies it by setting `world.auth`.
  if (key === 'POST /api/auth/register/options' || key === 'POST /api/auth/login/options') {
    return ok({ challenge: 'fake-challenge', rpId: 'localhost' });
  }
  if (key === 'POST /api/auth/register') {
    world.auth = { state: 'pending', code: 'K7QF-2M9D', label: str('label') ?? 'Passkey' };
    return ok(world.auth);
  }
  if (key === 'POST /api/auth/login') {
    world.auth = { state: 'signed_in', label: 'Chrome on macOS' };
    return ok(world.auth);
  }
  if (key === 'POST /api/auth/logout') {
    world.auth = { state: 'anonymous' };
    return ok(world.auth);
  }

  const secret = secretCommand(method, pathname, path, b, server);
  if (secret) return secret;

  // The slow worktree changes run as operations: the route answers at once with
  // the id, and the steps move on `server.stepMs`. A refusal the real step
  // makes is judged when its step runs, so it arrives on the operation.
  const operate = (spec: FakeOperationSpec): Reply => {
    const started = startOperation(server, spec);
    if ('busy' in started) {
      return {
        status: 400,
        body: {
          error: {
            code: 'invalid',
            message: `Operation ${started.busy} is already running here`,
            operationId: started.busy,
          },
        },
      };
    }
    return { status: 202, body: started };
  };
  const moveWorktree = (id: string, patch: Partial<Worktree> | null) =>
    server.change({ kind: 'worktree', ids: [id] }, (w) => {
      if (patch === null) delete w.worktrees[id];
      else w.worktrees[id] = { ...w.worktrees[id]!, ...patch };
    });
  // The real teardown stops every agent before git is asked, so a refused
  // close has still stopped them.
  const teardown = (id: string): FakeStep[] => [
    { name: 'stop_env', lines: ['Stopped the environment.'] },
    {
      name: 'stop_agents',
      run: () => {
        const stopped = Object.values(world.agents).filter(
          (a) => a.worktreeId === id && a.state !== 'exited',
        );
        for (const a of stopped) {
          world.agents[a.id] = { ...a, state: 'exited', exitCode: 0, pendingRequestIds: [] };
        }
        if (stopped.length) server.change({ kind: 'agent', ids: stopped.map((a) => a.id) });
      },
    },
    { name: 'stop_sessions' },
  ];
  const workspace = (worktree: Worktree): FakeStep => ({
    name: 'close_workspace',
    lines: [`Closed cmux workspace '${worktree.project}-${worktree.nato}'.`],
  });
  const closed = { isClosed: true, branch: '' };

  // The end of a worktree, as each worktree route and each Dismiss chain runs it.
  const worktreeEnds: Record<
    'close' | 'shelve' | 'trash' | 'delete',
    (w: Worktree) => FakeOperationSpec
  > = {
    close: (worktree) => {
      const id = worktree.id;
      return {
        kind: 'close',
        worktreeId: id,
        keys: [`worktree:${id}`],
        project: worktree.project,
        doing: `Closing ${worktree.nato}`,
        done: `Closed ${worktree.nato}`,
        failing: 'Could not close the worktree',
        steps: [
          ...teardown(id),
          { name: 'rescue_env_vars' },
          {
            name: 'git_close',
            lines: [`Closing worktree '${worktree.nato}'...`],
            // Both refusals the real close makes, in its order — dirty tree,
            // then unmerged commits — with the model's own wording.
            refuse: () => {
              const now = world.worktrees[id]!;
              if (now.dirtyFiles > 0) return 'Worktree has uncommitted changes';
              if (now.localCommits > 0) {
                return `Worktree has ${now.localCommits} commit(s) not merged to origin/main`;
              }
              return undefined;
            },
            run: () => moveWorktree(id, closed),
          },
          workspace(worktree),
        ],
      };
    },
    // No dirty-tree or unmerged-commit check: skipping them is what makes
    // this a force close.
    shelve: (worktree) => ({
      kind: 'shelve',
      worktreeId: worktree.id,
      keys: [`worktree:${worktree.id}`],
      project: worktree.project,
      doing: `Shelving ${worktree.nato}`,
      done: `Shelved ${worktree.nato}`,
      failing: 'Could not close the worktree',
      steps: [
        ...teardown(worktree.id),
        { name: 'rescue_env_vars' },
        { name: 'git_close', run: () => moveWorktree(worktree.id, closed) },
        workspace(worktree),
      ],
    }),
    // Uncommitted work is committed as wip, so nothing here refuses it.
    trash: (worktree) => ({
      kind: 'trash',
      worktreeId: worktree.id,
      keys: [`worktree:${worktree.id}`],
      project: worktree.project,
      doing: `Trashing ${worktree.nato}`,
      done: `Trashed ${worktree.nato}`,
      failing: 'Could not trash the worktree',
      steps: [
        { name: 'guard' },
        ...teardown(worktree.id),
        { name: 'rescue_env_vars' },
        { name: 'commit_wip' },
        { name: 'close_pr' },
        { name: 'rename_remote' },
        { name: 'detach', run: () => moveWorktree(worktree.id, closed) },
        { name: 'rename' },
        workspace(worktree),
      ],
    }),
    delete: (worktree) => ({
      kind: 'delete',
      worktreeId: worktree.id,
      keys: [`worktree:${worktree.id}`],
      project: worktree.project,
      doing: `Deleting ${worktree.nato}`,
      done: `Deleted ${worktree.nato}`,
      failing: 'Could not remove the worktree',
      steps: [
        { name: 'check_dirty' },
        ...teardown(worktree.id),
        { name: 'git_remove', run: () => moveWorktree(worktree.id, null) },
        workspace(worktree),
      ],
    }),
  };
  /** Why a worktree cannot end now, as `validate.py` words it; `undefined` when it can. */
  const endRefusal = (chain: keyof typeof worktreeEnds, id: string): Reply | undefined => {
    const worktree = world.worktrees[id];
    if (!worktree) return notFound(`worktree ${id}`);
    if (worktree.nato === '_main') {
      return error(400, 'invalid', `${worktree.nato} holds the main checkout and cannot be closed`);
    }
    // A closed worktree is removable: deleting a parked one is the point.
    if (chain !== 'delete' && worktree.isClosed) {
      return error(400, 'invalid', `Worktree ${id} is closed already`);
    }
    return undefined;
  };

  // The steps that launch a task. They learn in memory, so a retry runs them again.
  const LAUNCH_STEPS = ['open_worktree', 'write_env', 'start_agent'];
  // What the last launch steps built undo on a refused or failed end.
  let launchRollback: (() => void) | undefined;
  // A launch opens the task's worktree, writes its .env and starts its agent.
  // The worktree is the open one on the task's branch, when the world has one.
  const launchSteps = (taskId: () => TaskId, model = ''): FakeStep[] => {
    let worktreeId = '';
    let previous: TaskStatus | null = null;
    let started = false;
    launchRollback = () => {
      // The task goes back to where it was unless its agent started.
      const task = world.tasks[taskId()];
      if (!task || previous === null || started) return;
      const status = previous;
      server.change({ kind: 'task', ids: [task.id] }, (w) => {
        w.tasks[task.id] = { ...task, status };
      });
    };
    return [
      {
        name: 'open_worktree',
        lines: ['Reused the worktree.'],
        run: (target) => {
          const task = world.tasks[taskId()]!;
          worktreeId =
            Object.values(world.worktrees).find(
              (w) => w.project === task.project && w.branch === task.branch && !w.isClosed,
            )?.id ?? '';
          previous = task.status;
          server.change({ kind: 'task', ids: [task.id] }, (w) => {
            w.tasks[task.id] = { ...task, status: 'in-progress' };
          });
          if (worktreeId) target({ worktreeId });
        },
      },
      { name: 'write_env', lines: ['.env unchanged.'] },
      {
        name: 'start_agent',
        run: (target) => {
          const task = world.tasks[taskId()]!;
          const agentId = `new${mint()}`;
          world.agents[agentId] = {
            ...makeNewAgent(agentId, {
              taskId: task.id,
              project: task.project,
              model: model || task.model,
              mode: '',
            }),
            worktreeId,
          };
          world.desk[`task:${task.id}`] ??= { id: `task:${task.id}`, addedAt: now() };
          started = true;
          server.change({ kind: 'agent', ids: [agentId] });
          server.change({ kind: 'desk', ids: [`task:${task.id}`] });
          target({ agentId });
        },
      },
    ];
  };

  const stopAgent = (agentId: AgentId): FakeStep => ({
    name: 'stop_agent',
    lines: [`Stopped ${agentId}.`],
    run: () =>
      server.change({ kind: 'agent', ids: [agentId] }, (w) => {
        w.agents[agentId] = {
          ...w.agents[agentId]!,
          state: 'exited',
          exitCode: 0,
          pendingRequestIds: [],
        };
      }),
  });
  const revive = (agentId: AgentId) =>
    server.change({ kind: 'agent', ids: [agentId] }, (w) => {
      w.agents[agentId] = { ...w.agents[agentId]!, state: 'idle', exitCode: null };
    });
  const resume = (agent: Agent): Reply =>
    operate({
      kind: 'resume',
      keys: [`agent:${agent.id}`],
      project: agent.project,
      worktreeId: agent.worktreeId || null,
      taskId: agent.taskId || null,
      agentId: agent.id,
      doing: `Resuming ${agent.id}`,
      done: `Resumed ${agent.id}`,
      failing: 'Could not resume',
      steps: [
        { name: 'resume_agent', lines: [`Resumed ${agent.id}.`], run: () => revive(agent.id) },
      ],
    });
  // A live node draws with no desk entry, so there may be none to take.
  const offDesk = (deskId: string): FakeStep => ({
    name: 'off_desk',
    lines: () => [deskId in world.desk ? 'Taken off the desk.' : 'Not on the desk.'],
    run: () => {
      if (!(deskId in world.desk)) return;
      server.change({ kind: 'desk', ids: [deskId] }, (w) => {
        delete w.desk[deskId];
      });
    },
  });
  /** The fake's naming, as `/api/tasks/infer` answers it: the prose's first line. */
  const inferNames = (draft: string) => {
    const title = draft.split('\n')[0]!.trim().slice(0, 80);
    const slug =
      title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .split('-')
        .slice(0, 4)
        .join('-') || 'task';
    return { title, branch: `feat/${slug}` };
  };

  let m = pathname.match(
    /^\/api\/agents\/([^/]+)\/(approve|deny|answer|say|run|stop|interrupt|resume|set-mode)$/,
  );
  if (m && method === 'POST') {
    const agentId = m[1]!;
    const agent = world.agents[agentId];
    if (!agent) return notFound(`agent ${agentId}`);
    const action = m[2]!;
    // A subagent is read, never driven: the refusal names the parent to drive.
    if (agent.parent) {
      return error(
        400,
        'invalid',
        `${agentId} is a subagent of ${agent.parent}; drive ${agent.parent}`,
      );
    }
    if (action === 'resume') {
      if (agent.state !== 'exited') return error(400, 'invalid', `Agent ${agentId} is running`);
      return resume(agent);
    }
    if (agent.state === 'exited') return error(409, 'agent_exited', `Agent ${agentId} has exited`);
    if (action === 'say') {
      const text = str('text')?.trim() ?? '';
      if (!text) return error(400, 'invalid', 'Message is empty');
      server.append(agentId, {
        id: `m${mint()}`,
        ts: now(),
        type: 'message',
        role: 'user',
        markdown: text,
      });
      return ok({});
    }
    if (action === 'run') {
      const command = str('command')?.trim() ?? '';
      if (!command) return error(400, 'invalid', 'Command is empty');
      // The host runs it and injects the turns; the fake states the result.
      server.append(agentId, {
        id: `m${mint()}`,
        ts: now(),
        type: 'shell',
        command,
        output: '',
        status: 'done',
      });
      return ok({});
    }
    if (action === 'set-mode') {
      const mode = MODES.find((m) => m === str('mode'));
      if (!mode) return error(400, 'invalid', `Unknown mode: ${str('mode') ?? ''}`);
      // The real child announces the new mode itself; the fake does it here.
      world.agents[agentId] = { ...agent, permissionMode: mode };
      server.change({ kind: 'agent', ids: [agentId] });
      return ok({});
    }
    if (action === 'interrupt') {
      // This guard stands in for the *host*, not for `orchestrator/validate.py`,
      // which has none: the world's state is a snapshot, so the real refusal is
      // the daemon's. It matches the daemon's INTERRUPTIBLE set — a waiting
      // agent is interruptible, and the daemon denies its open asks first.
      if (agent.state === 'idle') {
        return error(400, 'invalid', `Agent ${agentId} is not running a turn`);
      }
      const denied = agent.pendingRequestIds;
      world.agents[agentId] = { ...agent, state: 'idle', pendingRequestIds: [], waitingOn: '' };
      // The daemon denies each open ask, and the normaliser files a denied
      // question as declined.
      for (const item of server.transcripts[agentId]?.items ?? []) {
        if (item.type === 'question' && denied.includes(item.requestId)) {
          server.patch(agentId, item.id, { declined: true, reason: 'Interrupted by user' });
        }
      }
      const retired: string[] = [];
      for (const item of Object.values(world.attention)) {
        if (item.requestId && denied.includes(item.requestId) && item.clearedAt === null) {
          world.attention[item.id] = { ...item, clearedAt: now() };
          retired.push(item.id);
        }
      }
      server.change({ kind: 'agent', ids: [agentId] });
      if (retired.length) server.change({ kind: 'attention', ids: retired });
      return ok({});
    }
    if (action === 'stop') {
      return operate({
        kind: 'terminate',
        keys: [`agent:${agentId}`],
        project: agent.project,
        worktreeId: agent.worktreeId || null,
        taskId: agent.taskId || null,
        agentId,
        doing: `Terminating ${agentId}`,
        done: `Terminated ${agentId}`,
        failing: 'Could not terminate',
        steps: [stopAgent(agentId)],
      });
    }
    // approve, deny, answer: the named wait, answered.
    const requestId = str('requestId');
    if (agent.pendingRequestIds.length === 0)
      return error(409, 'not_waiting', `Agent ${agentId} is not waiting`);
    if (!requestId || !agent.pendingRequestIds.includes(requestId)) {
      return error(409, 'stale_request', `Request ${requestId} is no longer pending`);
    }
    if (action === 'deny' && !str('reason')?.trim()) {
      return error(400, 'invalid', 'A reason is required');
    }
    const wait = server.transcripts[agentId]?.items.find(
      (i) => 'requestId' in i && i.requestId === requestId,
    );
    // Mirrors `orchestrator/validate.py`: the named wait decides, and an
    // unknown item is let through there for the same reason.
    const answerable = WAIT_FOR_ACTION[action] ?? [];
    if (wait && !answerable.includes(wait.type)) {
      const want = answerable.map(waitName).join(' or ');
      return error(
        409,
        'wrong_wait_kind',
        `Request ${requestId} is ${waitName(wait.type)}, not ${want}`,
      );
    }
    // The host's refusal: nothing is remembered that the agent did not offer.
    if (
      action === 'approve' &&
      b.remember === true &&
      !(wait && 'remember' in wait && wait.remember)
    ) {
      return error(409, 'invalid', `Request ${requestId} offers no remember`);
    }
    if (wait) {
      const patch: Partial<TranscriptItem> =
        action === 'answer'
          ? { answers: (b.answers ?? {}) as Record<string, string> }
          : action === 'approve'
            ? wait.type === 'permission_request'
              ? { decision: 'allow', ...(b.remember === true ? { remembered: true } : {}) }
              : { decision: 'approve' }
            : wait.type === 'question'
              ? { declined: true, reason: str('reason') }
              : { decision: 'deny', reason: str('reason') };
      server.patch(agentId, wait.id, patch);
    }
    // Only the answered ask ends; the others stand, as `normalise.end_wait` does
    // it. `waitingOn` then names the oldest of those, and the state is left
    // alone until the last wait goes — ending one ask says nothing about the
    // kind of the next.
    const held = agent.pendingRequestIds.filter((id) => id !== requestId);
    // `held[0]`, not the first that resolves: the server reads its oldest off
    // the pending map, which never holds an id without an item.
    const oldest = server.transcripts[agentId]?.items.find(
      (i) => 'requestId' in i && i.requestId === held[0],
    );
    world.agents[agentId] = {
      ...agent,
      // The success path of the daemon's `_approve_plan`: the agent moves to auto.
      ...(action === 'approve' && wait?.type === 'plan_review' ? { permissionMode: 'auto' } : {}),
      state: held.length > 0 ? agent.state : 'processing',
      pendingRequestIds: held,
      waitingOn: oldest ? summaryOf(oldest) : '',
    };
    const cleared: string[] = [];
    for (const item of Object.values(world.attention)) {
      if (item.requestId === requestId && item.clearedAt === null) {
        world.attention[item.id] = { ...item, clearedAt: now() };
        cleared.push(item.id);
      }
    }
    for (const doc of Object.values(world.documents)) {
      if (doc.source.type === 'plan_review' && doc.source.requestId === requestId) {
        world.documents[doc.id] = {
          ...doc,
          status: action === 'approve' ? 'approved' : 'changes-requested',
        };
        server.change({ kind: 'document', ids: [doc.id] });
      }
    }
    server.change({ kind: 'agent', ids: [agentId] });
    if (cleared.length) server.change({ kind: 'attention', ids: cleared });
    return ok({});
  }

  m = pathname.match(/^\/api\/documents\/([^/]+)\/(link|unlink|archive|unarchive)$/);
  if (m && method === 'POST') {
    const doc = world.documents[m[1]!];
    if (!doc?.taskId) return notFound(`document ${m[1]}`);
    const action = m[2]!;
    if (action === 'archive' || action === 'unarchive') {
      world.documents[doc.id] = { ...doc, archived: action === 'archive' };
      server.change({ kind: 'document', ids: [doc.id] });
      return ok({ archived: action === 'archive' });
    }
    const taskId = str('taskId') ?? '';
    const fragment = str('fragment') ?? '';
    if (!(taskId in world.tasks)) return notFound(`task ${taskId}`);
    if (taskId === doc.taskId) return error(400, 'invalid', `${taskId} owns the document`);
    if (fragment && !fakeFragments(doc.markdown).includes(fragment)) {
      return error(400, 'invalid', `The document has no fragment #${fragment}`);
    }
    const others = doc.links.filter((l) => l.taskId !== taskId || l.fragment !== fragment);
    world.documents[doc.id] = {
      ...doc,
      links: action === 'link' ? [...others, { taskId, fragment }] : others,
    };
    server.change({ kind: 'document', ids: [doc.id] });
    return ok({});
  }

  // Mirrors Orchestrator._dismiss_review: no version, and the agent hears nothing.
  m = pathname.match(/^\/api\/documents\/([^/]+)\/dismiss-review$/);
  if (m && method === 'POST') {
    const doc = world.documents[m[1]!];
    if (!doc) return notFound(`document ${m[1]}`);
    const members = groupMembers(Object.values(world.documents), doc.group.id);
    const group = members.length ? members : [doc];
    const ids = new Set(group.map((d) => d.id));
    const awaiting = group.filter((d) => d.status === 'awaiting-review');
    for (const member of awaiting) world.documents[member.id] = { ...member, status: 'stale' };
    if (awaiting.length) server.change({ kind: 'document', ids: awaiting.map((d) => d.id) });
    const retired: string[] = [];
    for (const item of Object.values(world.attention)) {
      if (
        item.kind === 'document_review' &&
        item.documentId &&
        ids.has(item.documentId) &&
        item.clearedAt === null
      ) {
        world.attention[item.id] = { ...item, clearedAt: now() };
        retired.push(item.id);
      }
    }
    if (retired.length) server.change({ kind: 'attention', ids: retired });
    return ok({});
  }

  m = pathname.match(/^\/api\/documents\/([^/]+)\/(approve|request-changes)$/);
  if (m && method === 'POST') {
    const doc = world.documents[m[1]!];
    if (!doc) return notFound(`document ${m[1]}`);
    if (doc.version !== b.version) {
      return error(409, 'stale_version', `Document is at v${doc.version}, not v${b.version}`);
    }
    if (doc.status !== 'awaiting-review') {
      return error(400, 'invalid', `Document is ${doc.status}, not awaiting review`);
    }
    if (doc.source.type === 'plan_review') {
      // A plan review is the agent's own wait; it is answered on the agent.
      return error(400, 'invalid', 'A plan review is answered on the agent, not the document');
    }
    const approving = m[2] === 'approve';
    if (!approving && !str('summary')?.trim()) {
      return error(400, 'invalid', 'Say what should change');
    }
    if (!approving) {
      // Request changes is a relay: the agent hears the summary as an event.
      server.append(doc.agentId, {
        id: `m${mint()}`,
        ts: now(),
        type: 'external_event',
        source: 'orchestrator-ui',
        eventType: 'document.changes_requested',
        attrs: { title: doc.group.title },
        markdown: `The user requested changes to ${doc.group.title}:\n\n${str('summary')}`,
      });
    }
    // The verdict settles every current member of the clicked document's group.
    const members = groupMembers(Object.values(world.documents), doc.group.id);
    // Approving a task set promotes its drafts: the gate is structural, so
    // until the user approves, nothing was created.
    const taskIds: TaskId[] = [];
    if (approving && members.every((d) => d.kind === 'tasks' && d.source.type === 'draft_file')) {
      const agent = world.agents[doc.agentId];
      const project = agent?.project ?? '';
      for (const [i, member] of members.entries()) {
        const path = member.source.type === 'draft_file' ? member.source.filename : '';
        const name = path.replace(/^.*\//, '').replace(/^draft-|\.md$/g, '');
        const taskId = `${project}/NEW-${mint()}`;
        world.tasks[taskId] = {
          ...makeNewTask(taskId, project, name, {}),
          // Chained in tag order, as the notebook wires them.
          follows: i === 0 ? [] : [taskIds[i - 1]!],
          actionable: i === 0,
          startedAt: '',
        };
        taskIds.push(taskId);
      }
      server.change({ kind: 'task', ids: taskIds });
    }
    if (approving) {
      // Mirrors Orchestrator._tell_agent_of_approval's text.
      server.append(doc.agentId, {
        id: `m${mint()}`,
        ts: now(),
        type: 'external_event',
        source: 'orchestrator-ui',
        eventType: 'document.approved',
        attrs: { title: doc.group.title },
        markdown: taskIds.length
          ? `The user approved ${doc.group.title}, which promoted the drafts. ` +
            `The tasks now exist: ${taskIds.join(', ')}. Do not promote them again.`
          : `The user approved ${doc.group.title}. Continue with the work.`,
      });
    }
    const ids = new Set(members.map((d) => d.id));
    for (const member of members) {
      world.documents[member.id] = {
        ...member,
        status: approving ? 'approved' : 'changes-requested',
      };
    }
    server.change({ kind: 'document', ids: [...ids] });
    const retired: string[] = [];
    for (const item of Object.values(world.attention)) {
      if (item.documentId && ids.has(item.documentId) && item.clearedAt === null) {
        world.attention[item.id] = { ...item, clearedAt: now() };
        retired.push(item.id);
      }
    }
    if (retired.length) server.change({ kind: 'attention', ids: retired });
    return ok({ taskIds });
  }

  // The Merge request's actions, as `server.py` answers them. The fake finds
  // the request on the worktree node that shows it.
  m = pathname.match(/^\/api\/tasks\/(.+)\/merge-request\/(merge|rebase|retry)$/);
  if (m && method === 'POST') {
    const taskId = m[1]!;
    const action = m[2]!;
    const worktree = Object.values(world.worktrees).find((w) => w.mergeRequest?.task === taskId);
    const mr = worktree?.mergeRequest;
    if (!worktree || !mr) return error(400, 'invalid', `Task ${taskId} has no open Merge request`);
    const want = { merge: 'passed', rebase: 'stale', retry: 'failed' }[action];
    if (mr.status !== want) return error(400, 'invalid', `Merge request ${mr.id} is ${mr.status}`);
    if (action === 'merge') {
      if (str('sha') !== mr.sha) {
        return error(400, 'invalid', `Merge request ${mr.id} is now at ${mr.sha.slice(0, 7)}`);
      }
      return operate({
        kind: 'merge',
        keys: [`merge:${worktree.project}`],
        project: worktree.project,
        taskId,
        doing: `Merging ${mr.id} at ${mr.sha.slice(0, 7)} into main`,
        done: `Merged ${mr.id} at ${mr.sha.slice(0, 7)} into main`,
        failing: `Could not merge ${mr.id}`,
        steps: [
          { name: 'check' },
          {
            name: 'push',
            run: () => moveWorktree(worktree.id, { mergeRequest: { ...mr, status: 'merged' } }),
          },
          { name: 'branch' },
          { name: 'main' },
          { name: 'tell' },
        ],
      });
    }
    if (action === 'retry') {
      moveWorktree(worktree.id, { mergeRequest: { ...mr, status: 'queued', detail: '' } });
    }
    return ok({ ...mr, status: action === 'retry' ? 'queued' : mr.status });
  }

  m = pathname.match(/^\/api\/tasks\/(.+)\/launch$/);
  if (m && method === 'POST') {
    const task = world.tasks[m[1]!];
    if (!task) return notFound(`task ${m[1]}`);
    // A **New session** may reopen a done task whose followed builds ended, as `validate.py` allows.
    const reopens =
      b.newSession === true && task.done && task.follows.every((f) => buildEnded(world.tasks[f]));
    if (!task.actionable && !reopens) {
      return error(400, 'invalid', `Task ${task.id} is not actionable`);
    }
    return operate({
      kind: 'launch',
      keys: [`task:${task.id}`],
      project: task.project,
      taskId: task.id,
      doing: `Launching ${task.title}`,
      done: `Launched ${task.title}`,
      failing: 'Could not launch',
      steps: launchSteps(() => task.id, str('model') ?? ''),
      rollback: launchRollback,
      replay: LAUNCH_STEPS,
    });
  }

  m = pathname.match(/^\/api\/tasks\/(.+)\/status$/);
  if (m && method === 'POST') {
    const task = world.tasks[m[1]!];
    if (!task) return notFound(`task ${m[1]}`);
    // `done` resolves to the task's done status, and leaves a done task as it
    // is, as `move` in `task.py` does.
    const done = doneStatuses(task.postMerge);
    const asked = str('status');
    const status = asked !== 'done' ? (asked as TaskStatus) : task.done ? task.status : done[0]!;
    world.tasks[task.id] = { ...task, status, done: done.includes(status) };
    server.change({ kind: 'task', ids: [task.id, ...refreshActionable(world, task.id)] });
    return ok({ status });
  }

  m = pathname.match(/^\/api\/tasks\/(.+)$/);
  if (m && method === 'PATCH') {
    const task = world.tasks[m[1]!];
    if (!task) return notFound(`task ${m[1]}`);
    // The same rules `validate.py` applies to a rewire, so a refused drag is
    // refused here too rather than silently written.
    if (b.follows !== undefined) {
      if (!Array.isArray(b.follows)) return error(400, 'invalid', 'follows must be a list');
      for (const followed of b.follows as string[]) {
        if (followed === task.id) {
          return error(400, 'invalid', 'A task cannot follow itself');
        }
        if (!world.tasks[followed]) return notFound(`task ${followed}`);
      }
      if (reaches(world, b.follows as string[], task.id)) {
        return error(400, 'invalid', 'That would make a cycle');
      }
    }
    // The link is the task's field, so the server re-derives both sides.
    // An id the task already holds passes, as the server's `_check_comm_ids` lets it.
    if (b.comms !== undefined) {
      if (!isStrings(b.comms)) return error(400, 'invalid', 'comms is a list of comm ids');
      for (const id of b.comms) {
        if (!world.comms[id] && !task.comms.includes(id)) return notFound(`comm ${id}`);
      }
      b.comms = [...new Set(b.comms)];
    }
    world.tasks[task.id] = { ...task, ...(b as TaskEdit & { comms?: string[] }) };
    server.change({ kind: 'task', ids: [task.id, ...refreshActionable(world, task.id)] });
    const relinked = deriveComms(world);
    if (relinked.length > 0) server.change({ kind: 'comm', ids: relinked });
    return ok({});
  }

  // The id is the rest of the path, but never past a subroute: the real route
  // is two segments and the seed world's ids are one, so both are taken and a
  // DELETE subroute added later is not swallowed as a task id.
  m = pathname.match(/^\/api\/tasks\/([^/]+(?:\/[^/]+)?)$/);
  if (m && method === 'DELETE') {
    const task = world.tasks[m[1]!];
    if (!task) return notFound(`task ${m[1]}`);
    delete world.tasks[task.id];
    // Everything the real delete does, not just the row: the model strips the
    // id from every dependent's `follows`, and the server's forced refresh
    // prunes the desk entry. A fake that dropped only the task would let a UI
    // bug through.
    const deskId = `task:${task.id}`;
    const hadDeskEntry = deskId in world.desk;
    delete world.desk[deskId];
    const rewired: string[] = [];
    for (const other of Object.values(world.tasks)) {
      if (!other.follows.includes(task.id)) continue;
      // Terminal tasks keep their history, as `model.delete` leaves them.
      if (isTerminal(other)) continue;
      world.tasks[other.id] = {
        ...other,
        follows: other.follows.filter((f) => f !== task.id),
      };
      rewired.push(other.id);
    }
    server.change({ kind: 'task', ids: [task.id, ...rewired] });
    if (hadDeskEntry) server.change({ kind: 'desk', ids: [deskId] });
    const relinked = deriveComms(world);
    if (relinked.length > 0) server.change({ kind: 'comm', ids: relinked });
    return ok({});
  }

  if (pathname === '/api/tasks/infer' && method === 'POST') {
    const project = str('project') ?? '';
    const draft = str('draft')?.trim() ?? '';
    if (!world.projects[project]) return notFound(`project ${project}`);
    if (!draft) return error(400, 'invalid', 'Nothing to create');
    // The real server asks a model; this reads the draft's first line, so a
    // test gets a plausible naming with no network.
    return ok({ ...inferNames(draft), command: '', mode: 'auto' });
  }

  const scoped = HOST_SCOPED.exec(pathname);
  if (scoped && method === 'POST') {
    const [, name, rest] = scoped as unknown as [string, string, string];
    const refused = refuseHostScoped(world, name, `POST ${rest}`);
    if (refused) return refused;
    if (!remoteSystem(world, name).canUpdate)
      return error(409, 'cannot_update', 'This is a development build, not the host service.');
    return { status: 202, body: {} };
  }

  if (pathname === '/api/self/update' && method === 'POST') {
    if (!world.system.canUpdate)
      return error(
        409,
        'cannot_update',
        'This is a development build, not the host service: mael self update would update the production install, not this server.',
      );
    // The job, not the server, writes the record: a test writes it to `world.system.update`.
    return { status: 202, body: {} };
  }

  if (pathname === '/api/projects' && method === 'POST') {
    const gitUrl = str('gitUrl')?.trim() ?? '';
    if (!gitUrl) return error(400, 'invalid', 'A git URL is required');
    const name = projectNameOf(gitUrl);
    if (world.projects[name]) return error(400, 'invalid', `Project ${name} already exists`);
    return operate({
      kind: 'addProject',
      keys: [`project:${name}`],
      project: name,
      doing: `Adding ${name}`,
      done: `Added ${name}`,
      failing: `Could not add ${name}`,
      steps: [
        {
          name: 'clone',
          lines: [`Cloned ${gitUrl}.`],
          run: () => {
            server.change({ kind: 'project', ids: [name] }, (w) => {
              w.projects[name] = makeProject({ id: name, name });
            });
            // A clone makes the main checkout, as `mael project add` does.
            const mainId = `${name}-_main`;
            server.change({ kind: 'worktree', ids: [mainId] }, (w) => {
              w.worktrees[mainId] = mainCheckout(name, mainId, w.system.projectsDir);
            });
          },
        },
      ],
    });
  }

  // A create or a plan that launches may name a **Remote host**, refused as
  // `validate.py` refuses it. The fake's launch then runs here regardless.
  const launchHostRefusal = (): Reply | undefined => {
    const host = str('host');
    if (!host) return undefined;
    if (!b.launch) return error(400, 'invalid', 'host needs launch');
    if (b.sensitive === true)
      return error(400, 'invalid', 'A sensitive task runs on this host only');
    const remote = world.host?.remoteHosts.find((h) => h.name === host);
    if (!remote) return error(400, 'invalid', `No remote host ${host}`);
    if (!remote.online) return error(400, 'invalid', `${host} is offline`);
    return undefined;
  };

  if (pathname === '/api/tasks' && method === 'POST') {
    const project = str('project') ?? '';
    if (!world.projects[project]) return notFound(`project ${project}`);
    const title = str('title')?.trim() ?? '';
    const content = str('content')?.trim() ?? '';
    if (!title && !content) return error(400, 'invalid', 'A title or prose is required');
    if (b.comms !== undefined) {
      if (!isStrings(b.comms)) return error(400, 'invalid', 'comms is a list of comm ids');
      const unknown = b.comms.find((id) => !world.comms[id]);
      if (unknown) return notFound(`comm ${unknown}`);
    }
    if (b.follows !== undefined) {
      if (!isStrings(b.follows)) return error(400, 'invalid', 'follows must be a list');
      const unknown = b.follows.find((id) => !world.tasks[id]);
      if (unknown) return notFound(`task ${unknown}`);
    }
    const refused = launchHostRefusal();
    if (refused) return refused;
    const taskId = `${project}/NEW-${mint()}`;
    const unnamed = (['title', 'branch'] as const).filter((f) => !str(f)?.trim());
    // As the server writes them: the prose's first line stands in for the
    // title, and an empty branch is `task/<id>`, until the operation names them.
    world.tasks[taskId] = {
      ...makeNewTask(taskId, project, title || content.split('\n')[0]!.slice(0, 60).trimEnd(), b),
      branch: str('branch')?.trim() || `task/${taskId.split('/')[1]}`,
      comms: b.comms ? [...new Set(b.comms as string[])] : [],
      follows: b.follows ? [...new Set(b.follows as string[])] : [],
    };
    refreshActionable(world, taskId);
    const relinked = deriveComms(world);
    if (relinked.length > 0) server.change({ kind: 'comm', ids: relinked });
    world.desk[`task:${taskId}`] = { id: `task:${taskId}`, addedAt: now() };
    server.change({ kind: 'task', ids: [taskId] });
    server.change({ kind: 'desk', ids: [`task:${taskId}`] });
    if (!unnamed.length && !b.launch) return ok({ taskId });
    const nameTask: FakeStep = {
      name: 'name_task',
      run: () => {
        const task = world.tasks[taskId]!;
        const names = inferNames(task.content);
        const named = Object.fromEntries(unnamed.map((f) => [f, names[f]]));
        server.change({ kind: 'task', ids: [taskId] }, (w) => {
          w.tasks[taskId] = { ...task, ...named };
        });
      },
    };
    const started = operate({
      kind: 'create',
      keys: [`task:${taskId}`],
      project,
      taskId,
      doing: `Creating ${world.tasks[taskId]!.title}`,
      done: `Created ${world.tasks[taskId]!.title}`,
      failing: 'Could not create the task',
      steps: [
        ...(unnamed.length ? [nameTask] : []),
        ...(b.launch ? launchSteps(() => taskId, str('model') ?? '') : []),
      ],
      rollback: b.launch ? launchRollback : undefined,
      replay: LAUNCH_STEPS,
    });
    return { ...started, body: { taskId, ...(started.body as object) } };
  }

  if (pathname === '/api/linear/tasks' && method === 'POST') {
    const project = str('project') ?? '';
    if (!world.projects[project]) return notFound(`project ${project}`);
    if (!world.projects[project]!.hasLinear) {
      return error(400, 'invalid', `${project} names no Linear team`);
    }
    const issueId = str('issueId')?.trim() ?? '';
    if (!issueId) return error(400, 'invalid', 'An issue is required');
    const mode = str('mode');
    if (mode !== undefined && !MODES.some((m) => m === mode)) {
      return error(400, 'invalid', `No mode ${mode}`);
    }
    const refused = launchHostRefusal();
    if (refused) return refused;
    // The same task `mael linear plan` writes: the real server builds these
    // fields from the issue's brief, and this fake from its id alone.
    let taskId = '';
    return operate({
      kind: 'plan',
      keys: [`linear:${project}/${issueId}`],
      project,
      doing: `Planning ${issueId}`,
      done: `Planned ${issueId}`,
      failing: `Could not plan ${issueId}`,
      steps: [
        { name: 'read_issue', lines: [`Read ${issueId}.`] },
        { name: 'name_task' },
        {
          name: 'write_task',
          run: (target) => {
            taskId = `${project}/NEW-${mint()}`;
            world.tasks[taskId] = {
              ...makeNewTask(taskId, project, `Plan ${issueId}`, {
                command: str('command') ?? 'plan-task',
                mode: MODES.find((m) => m === mode) ?? 'normal',
                model: 'opus',
                content: `# ${issueId}`,
              }),
              parent: `linear.${issueId}`,
            };
            world.desk[`task:${taskId}`] = { id: `task:${taskId}`, addedAt: now() };
            server.change({ kind: 'task', ids: [taskId] });
            server.change({ kind: 'desk', ids: [`task:${taskId}`] });
            target({ taskId });
          },
        },
        ...(b.launch ? launchSteps(() => taskId) : []),
      ],
      rollback: b.launch ? launchRollback : undefined,
      replay: LAUNCH_STEPS,
    });
  }

  // As `foreman.start`: name the live foreman, resume the one that exited, or start one.
  if (pathname === '/api/foreman' && method === 'POST') {
    const foreman = foremanOf(world.agents);
    if (foreman && foreman.state !== 'exited') return ok({ agentId: foreman.id });
    if (foreman) return resume(foreman);
    return operate({
      kind: 'start',
      keys: ['foreman'],
      project: '',
      doing: 'Starting the foreman',
      done: 'Started the foreman',
      failing: 'Could not start the foreman',
      steps: [
        {
          name: 'start_agent',
          run: (target) => {
            const agentId = `new${mint()}`;
            world.agents[agentId] = {
              ...makeNewAgent(agentId, { taskId: '', project: '', model: '', mode: 'auto' }),
              cwd: FOREMAN_DIR,
              foreman: true,
            };
            server.change({ kind: 'agent', ids: [agentId] });
            target({ agentId });
          },
        },
      ],
    });
  }

  if (pathname === '/api/agents' && method === 'POST') {
    const project = str('project') ?? '';
    if (!world.projects[project]) return notFound(`project ${project}`);
    if (!str('prompt')?.trim()) return error(400, 'invalid', 'A prompt is required');
    // As `validate.py`.
    if (b.investigate && str('mode') === 'plan') {
      return error(400, 'invalid', 'An investigation cannot plan');
    }
    // `validate.py` refuses a non-Claude execute model here, so the fake holds
    // the same line: `/model` cannot change which binary is running.
    const executeModel = str('executeModel');
    if (executeModel && !/^(claude:)?[A-Za-z0-9._-]+$/.test(executeModel)) {
      return error(400, 'invalid', 'An execute model must be a Claude model');
    }
    let branch = str('branch')?.trim() ?? '';
    const typed = !!branch;
    let worktreeId = '';
    return operate({
      kind: 'start',
      keys: typed ? [`branch:${project}/${branch}`] : [],
      project,
      doing: typed ? `Starting an agent on ${branch}` : 'Starting an agent',
      done: typed ? `Started an agent on ${branch}` : 'Started an agent',
      failing: 'Could not start the agent',
      replay: LAUNCH_STEPS,
      steps: [
        ...(typed
          ? []
          : [
              {
                name: 'name_branch',
                run: () => {
                  branch = inferNames(str('prompt') ?? '').branch;
                },
              },
            ]),
        {
          name: 'open_worktree',
          run: (target) => {
            worktreeId =
              Object.values(world.worktrees).find(
                (w) => w.project === project && w.branch === branch && !w.isClosed,
              )?.id ?? '';
            if (worktreeId) target({ worktreeId });
          },
        },
        { name: 'write_env', lines: ['.env unchanged.'] },
        {
          name: 'start_agent',
          run: (target) => {
            const agentId = `new${mint()}`;
            // A free agent carries no task: that absence is what makes it free.
            world.agents[agentId] = {
              ...makeNewAgent(agentId, {
                taskId: '',
                project,
                model: str('model') ?? '',
                mode: (str('mode') ?? '') as PermissionMode | '',
              }),
              worktreeId,
            };
            world.desk[`agent:${agentId}`] = { id: `agent:${agentId}`, addedAt: now() };
            server.change({ kind: 'agent', ids: [agentId] });
            server.change({ kind: 'desk', ids: [`agent:${agentId}`] });
            target({ agentId });
          },
        },
      ],
    });
  }

  const pushDevice = PUSH_DEVICE.exec(pathname);
  if (pushDevice && method === 'PUT') {
    const kinds = (b.kinds as string[] | undefined) ?? [...PUSH_KINDS];
    server.push.devices[decodeURIComponent(pushDevice[1]!)] = kinds;
    return ok({ kinds });
  }
  if (pushDevice && method === 'DELETE') {
    delete server.push.devices[decodeURIComponent(pushDevice[1]!)];
    return ok({});
  }
  if (/^\/api\/push\/presence\/[^/]+$/.test(pathname) && method === 'PUT') return ok({});
  const pushTest = /^\/api\/push\/devices\/([^/]+)\/test$/.exec(pathname);
  if (pushTest && method === 'POST') {
    if (!server.push.devices[decodeURIComponent(pushTest[1]!)])
      return error(404, 'unknown_id', 'This device has no subscription');
    return ok({ status: server.push.testStatus });
  }

  if (pathname.startsWith('/api/voice/') && method === 'POST' && !server.voice.available) {
    return error(409, 'voice_unavailable', 'Voice mode is not set up');
  }
  if (pathname === '/api/voice/transcription' && method === 'POST') {
    if (!b.file) return error(400, 'invalid', 'A transcription needs a file');
    return ok({ text: server.voice.transcript });
  }

  if (pathname === '/api/attachments' && method === 'POST') {
    const file = b.file as { name?: string; type?: string; size?: number } | undefined;
    const name = file?.name ?? 'image.png';
    const bucket = String(b.bucket ?? '');
    // The real route refuses an upload with no bucket -- see `routes.py`,
    // "An upload needs a project and a bucket". Defaulting one here hid a
    // surface that sent an empty bucket, so the fake holds the same line.
    if (!bucket) {
      return error(400, 'invalid', 'An upload needs a project and a bucket');
    }
    const url = `/api/attachments/${String(b.project ?? '')}/${bucket}/${name}`;
    const token = `{{MAEL_TASK_DIR}}/images/${bucket}/${name}`;
    // The real route sniffs the bytes. The fake takes the browser's type: the
    // tests' files are both.
    if (!file?.type || file.type.startsWith('image/')) {
      return ok({ markdown: `![${name}](${token})`, url, kind: 'image' });
    }
    return ok({ markdown: `[File: ${name}, ${file.size ?? 0} B](${token})`, url, kind: 'file' });
  }

  // Before every `{id}` route below, or the id pattern swallows `refresh`.
  if (pathname === '/api/worktrees/refresh' && method === 'POST') {
    // A re-read of the host. Nothing in the fake world moves.
    return ok({});
  }

  m = pathname.match(/^\/api\/worktrees\/([^/]+)\/close$/);
  if (m && method === 'POST') {
    const id = decodeURIComponent(m[1]!);
    return endRefusal('close', id) ?? operate(worktreeEnds.close(world.worktrees[id]!));
  }

  m = pathname.match(/^\/api\/worktrees\/([^/]+)\/force-close$/);
  if (m && method === 'POST') {
    const id = decodeURIComponent(m[1]!);
    return endRefusal('shelve', id) ?? operate(worktreeEnds.shelve(world.worktrees[id]!));
  }

  m = pathname.match(/^\/api\/worktrees\/([^/]+)\/trash$/);
  if (m && method === 'POST') {
    const id = decodeURIComponent(m[1]!);
    return endRefusal('trash', id) ?? operate(worktreeEnds.trash(world.worktrees[id]!));
  }

  m = pathname.match(/^\/api\/worktrees\/([^/]+)$/);
  if (m && method === 'DELETE') {
    const id = decodeURIComponent(m[1]!);
    return endRefusal('delete', id) ?? operate(worktreeEnds.delete(world.worktrees[id]!));
  }

  m = pathname.match(/^\/api\/worktrees\/([^/]+)\/sync$/);
  if (m && method === 'POST') {
    const id = decodeURIComponent(m[1]!);
    const worktree = world.worktrees[id];
    if (!worktree) return notFound(`worktree ${id}`);
    if (worktree.isClosed) return error(400, 'invalid', `Worktree ${id} is closed`);
    const mode = str('mode') ?? 'plain';
    if (!SYNC_MODES.includes(mode)) {
      return error(400, 'invalid', `Unknown sync mode: ${mode}`);
    }
    return operate({
      kind: 'sync',
      worktreeId: id,
      keys: [`worktree:${id}`],
      project: worktree.project,
      doing: `Syncing ${worktree.nato}`,
      done: `Synced ${worktree.nato}`,
      failing: 'Could not sync the worktree',
      steps: [
        {
          name: 'rebase',
          lines: [`Rebased ${worktree.branch} onto origin/main.`],
          // A sync moves counts the fake does not model, but it makes the PR
          // head the local head. The change still goes out, so a test can see
          // the call landed.
          run: () => {
            const now = world.worktrees[id]!;
            moveWorktree(id, now.prNumber != null && now.prMatch ? { prMatch: 'match' } : {});
          },
        },
      ],
    });
  }

  m = pathname.match(/^\/api\/worktrees\/([^/]+)\/merge-pr$/);
  if (m && method === 'POST') {
    const id = decodeURIComponent(m[1]!);
    const worktree = world.worktrees[id];
    if (!worktree) return notFound(`worktree ${id}`);
    // Refuses as `validate.py` does.
    if (worktree.prMatch === 'differ') {
      return error(
        400,
        'invalid',
        `The local branch differs from PR #${worktree.prNumber}. Sync it first.`,
      );
    }
    return operate({
      kind: 'merge',
      worktreeId: id,
      keys: [`worktree:${id}`],
      project: worktree.project,
      doing: `Merging the pull request of ${worktree.nato}`,
      done: `Merged the pull request of ${worktree.nato}`,
      failing: 'Could not merge the pull request',
      steps: [
        {
          name: 'merge_pr',
          run: () => moveWorktree(id, { prState: 'merged', prMergedAt: new Date().toISOString() }),
        },
      ],
    });
  }

  m = pathname.match(/^\/api\/worktrees\/([^/]+)\/auto-merge$/);
  if (m && method === 'POST') {
    const id = decodeURIComponent(m[1]!);
    const worktree = world.worktrees[id];
    if (!worktree) return notFound(`worktree ${id}`);
    const on = (body as { on?: unknown } | undefined)?.on;
    // Refuses as `validate.py` does, in brief.
    if (typeof on !== 'boolean') return error(400, 'invalid', 'on must be true or false');
    if (on && worktree.prMatch === 'differ') {
      return error(
        400,
        'invalid',
        `The local branch differs from PR #${worktree.prNumber}. Sync it first.`,
      );
    }
    // A plain command: the real server answers once its world holds the change.
    moveWorktree(id, { prAutoMerge: on });
    return ok({ on });
  }

  m = pathname.match(/^\/api\/operations\/([^/]+)\/seen$/);
  if (m && method === 'POST') {
    const id = decodeURIComponent(m[1]!);
    const op = world.operations[id];
    if (!op) return notFound(`operation ${id}`);
    server.change({ kind: 'operation', ids: [id] }, (w) => {
      w.operations[id] = { ...op, seen: true };
    });
    return ok({});
  }

  m = pathname.match(/^\/api\/operations\/([^/]+)\/retry$/);
  if (m && method === 'POST') {
    const id = decodeURIComponent(m[1]!);
    const op = world.operations[id];
    if (!op) return notFound(`operation ${id}`);
    if (op.state !== 'refused' && op.state !== 'failed') {
      return error(400, 'invalid', `Operation ${id} is ${op.state}`);
    }
    const again = retryOperation(server, id);
    // A seeded operation has no steps the fake can run again.
    if (again === null) return error(400, 'invalid', `Operation ${id} cannot run again here`);
    if ('busy' in again) {
      return error(400, 'invalid', `Operation ${again.busy} is already running here`);
    }
    return { status: 202, body: again };
  }

  m = pathname.match(/^\/api\/worktrees\/([^/]+)\/comments$/);
  if (m && method === 'POST') {
    const id = decodeURIComponent(m[1]!);
    const worktree = world.worktrees[id];
    if (!worktree) return notFound(`worktree ${id}`);
    if (worktree.isClosed) return error(400, 'invalid', `Worktree ${id} is closed`);
    const comments = Array.isArray(b.comments) ? (b.comments as ChangeComment[]) : [];
    if (comments.length === 0) return error(400, 'invalid', 'No comments to post');
    if (comments.some((c) => !String(c.body ?? '').trim())) {
      return error(400, 'invalid', 'A comment is empty');
    }
    const agents = trackedAgents(world, id);
    if (agents.length === 0) return error(400, 'invalid', `No agent is running in ${id}`);
    // The server's own wording is `format_change_comments`; the fake states
    // the result, one event per agent.
    const markdown = comments.map((c) => `${c.path}: ${c.body}`).join('\n\n');
    const refused = agents.filter((a) => a.id in server.hostRefuses);
    const told = agents.filter((a) => !(a.id in server.hostRefuses));
    // As the server does: the first refusal when nobody took the message.
    if (told.length === 0) return error(409, 'agent_exited', server.hostRefuses[refused[0]!.id]!);
    for (const agent of told) {
      server.append(agent.id, {
        id: `m${mint()}`,
        ts: now(),
        type: 'external_event',
        source: 'orchestrator-ui',
        eventType: 'changes.commented',
        attrs: { branch: worktree.branch },
        markdown,
      });
    }
    return ok({
      agentIds: told.map((a) => a.id),
      refused: refused.map((a) => ({ agentId: a.id, message: server.hostRefuses[a.id] })),
    });
  }

  m = pathname.match(/^\/api\/worktrees\/([^/]+)\/live-feedback\/([^/]+)\/params$/);
  if (m && method === 'POST') {
    const id = decodeURIComponent(m[1]!);
    const service = decodeURIComponent(m[2]!);
    const worktree = world.worktrees[id];
    if (!worktree) return notFound(`worktree ${id}`);
    if (worktree.isClosed) return error(400, 'invalid', `Worktree ${id} is closed`);
    const params = b.params as Record<string, unknown> | undefined;
    if (typeof params !== 'object' || params === null || Object.keys(params).length === 0) {
      return error(400, 'invalid', 'No params to set');
    }
    const connected = worktree.liveFeedback?.find((s) => s.service === service);
    if (!connected) return error(400, 'invalid', `${service} has no live feedback client`);
    for (const [name, value] of Object.entries(params)) {
      if (!(name in connected.params)) {
        return error(400, 'invalid', `${service} exposes no param ${name}`);
      }
      if (typeof value !== 'boolean')
        return error(400, 'invalid', 'A param value is true or false');
    }
    const agents = trackedAgents(world, id);
    if (agents.length === 0) return error(400, 'invalid', `No agent is running in ${id}`);
    const set = params as Record<string, boolean>;
    const changed = Object.keys(set).filter((name) => connected.params[name]!.value !== set[name]);
    if (changed.length === 0) return ok({});
    const liveFeedback = worktree.liveFeedback!.map((s) =>
      s.service !== service
        ? s
        : {
            ...s,
            params: Object.fromEntries(
              Object.entries(s.params).map(([name, p]) => [
                name,
                name in set ? { ...p, value: set[name]! } : p,
              ]),
            ),
          },
    );
    moveWorktree(id, { liveFeedback });
    // The server's own wording is `format_param_set`.
    const markdown = changed
      .map(
        (name) =>
          `The user turned ${connected.params[name]!.label} ${set[name] ? 'on' : 'off'} for ${service} on ${worktree.branch}.`,
      )
      .join('\n');
    for (const agent of agents) {
      server.append(agent.id, {
        id: `m${mint()}`,
        ts: now(),
        type: 'external_event',
        source: 'jig',
        eventType: 'jig.param_set',
        attrs: { branch: worktree.branch, service },
        markdown,
      });
    }
    return ok({});
  }

  m = pathname.match(/^\/api\/worktrees\/([^/]+)\/env$/);
  if (m && method === 'POST') {
    const id = decodeURIComponent(m[1]!);
    const worktree = world.worktrees[id];
    if (!worktree) return notFound(`worktree ${id}`);
    if (worktree.isClosed) return error(400, 'invalid', `Worktree ${id} is closed`);
    const action = str('action') ?? 'start';
    if (!ENV_ACTIONS.includes(action)) {
      return error(400, 'invalid', `Unknown environment action: ${action}`);
    }
    const named = str('service');
    const env: WorktreeEnv = worktree.env ?? { state: 'stopped', services: [] };
    if (named !== undefined && !env.services.some((s) => s.name === named)) {
      return error(400, 'invalid', `${id} has no service ${named}`);
    }
    if (b.install !== undefined && b.install !== null && typeof b.install !== 'boolean') {
      return error(400, 'invalid', 'install is true or false');
    }
    const subject = named ? `${named} in ${worktree.nato}` : `the environment of ${worktree.nato}`;
    const [doing, done] = ENV_WORDS[action]!;
    return operate({
      kind: 'env',
      worktreeId: id,
      keys: [`worktree:${id}`],
      project: worktree.project,
      doing: `${doing} ${subject}`,
      done: `${done} ${subject}`,
      failing: 'Could not change the environment',
      steps: [
        { name: 'stop_env' },
        {
          name: 'start_env',
          run: () => moveWorktree(id, { env: actOnEnv(env, action, named) }),
        },
      ],
    });
  }

  m = pathname.match(/^\/api\/worktrees\/([^/]+)\/terminal$/);
  if (m && method === 'POST') {
    const id = decodeURIComponent(m[1]!);
    const worktree = world.worktrees[id];
    if (!worktree) return notFound(`worktree ${id}`);
    if (worktree.isClosed) return error(400, 'invalid', `Worktree ${id} is closed`);
    const nato = worktree.nato.toUpperCase();
    if (ownerOf(id) !== world.client.host) {
      // An SSH shell in the browser's host's cmux: the real server keeps it out of the world.
      return ok({ shellUrl: `cmux://workspace/WS-${nato}@${world.client.host}/pane/P` });
    }
    const shellUrl = worktree.shellUrl || `cmux://workspace/WS-${nato}/pane/PANE-${nato}`;
    // No change notice: the real server's re-read reaches the page after this
    // reply, so a test sees what the reply alone does.
    world.worktrees[id] = { ...worktree, shellUrl };
    return ok({ shellUrl });
  }

  m = pathname.match(/^\/api\/desk\/(.+)\/dismiss$/);
  if (m && method === 'POST') {
    const deskId = decodeURIComponent(m[1]!);
    const [unitKind, unitId] = [
      deskId.slice(0, deskId.indexOf(':')),
      deskId.slice(deskId.indexOf(':') + 1),
    ];
    const task = unitKind === 'task' ? world.tasks[unitId] : undefined;
    const unitAgent = unitKind === 'agent' ? world.agents[unitId] : undefined;
    if (!task && !unitAgent) return notFound(`${unitKind} ${unitId}`);
    const name = task?.title ?? unitId;
    const project = task?.project ?? unitAgent!.project;
    const chain = str('chain') ?? '';
    const words = {
      doing: `Dismissing ${name}`,
      done: `Dismissed ${name}`,
      failing: 'Could not dismiss',
    };
    if (chain === 'terminate') {
      const live = Object.values(world.agents).find(
        (a) =>
          !a.parent &&
          a.state !== 'exited' &&
          (unitAgent ? a.id === unitAgent.id : a.taskId === task!.id),
      );
      if (!live) return error(409, 'agent_exited', `No agent is running for ${deskId}`);
      return operate({
        kind: 'dismiss',
        keys: [deskId, `agent:${live.id}`],
        project,
        taskId: task?.id ?? null,
        agentId: live.id,
        ...words,
        steps: [stopAgent(live.id), offDesk(deskId)],
      });
    }
    if (!(chain in worktreeEnds)) return error(400, 'invalid', `Unknown dismiss chain: ${chain}`);
    const end = chain as keyof typeof worktreeEnds;
    const worktreeId = str('worktreeId') ?? '';
    const refused = endRefusal(end, worktreeId);
    if (refused) return refused;
    const inner = worktreeEnds[end](world.worktrees[worktreeId]!);
    return operate({
      ...inner,
      kind: 'dismiss',
      keys: [deskId, ...inner.keys],
      taskId: task?.id ?? null,
      agentId: unitAgent?.id ?? null,
      ...words,
      steps: [...inner.steps, offDesk(deskId)],
    });
  }

  if (pathname === '/api/desk' && method === 'POST') {
    const id = str('id') ?? '';
    world.desk[id] = { id, addedAt: now() };
    server.change({ kind: 'desk', ids: [id] });
    return ok({});
  }
  m = pathname.match(/^\/api\/desk\/(.+)$/);
  if (m && method === 'DELETE') {
    const id = decodeURIComponent(m[1]!);
    if (!(id in world.desk)) return error(404, 'unknown_id', `${id} is not on the desk`);
    delete world.desk[id];
    server.change({ kind: 'desk', ids: [id] });
    return ok({});
  }
  if (pathname === '/api/comms' && method === 'POST') {
    const title = str('title')?.trim() ?? '';
    if (!title) return error(400, 'invalid', 'A title is required');
    const refused = commFieldsError(b, world);
    if (refused) return refused;
    const id = `new${mint()}`;
    world.comms[id] = {
      id,
      title,
      content: str('content') ?? '',
      recipients: Array.isArray(b.recipients) ? (b.recipients as string[]) : [],
      createdAt: now(),
      closedAt: '',
      category: (str('category') ?? '').trim(),
      project: str('project') ?? '',
      // No Task metadata generator here: a new comm shows its id until one is set.
      codename: '',
      taskIds: [],
      queued: [],
      updates: [],
    };
    server.change({ kind: 'comm', ids: [id] });
    return ok({ id, codename: '' });
  }

  if (pathname === '/api/comms/updates' && method === 'POST') {
    const ids: string[] = [];
    for (const comm of Object.values(world.comms)) {
      if (comm.queued.length === 0) continue;
      const update: CommUpdate = {
        id: `${comm.id}.${comm.updates.length + 1}`,
        commId: comm.id,
        createdAt: now(),
        items: comm.queued,
        content: updateContent(world, comm.queued),
        state: 'draft',
        sentAt: '',
      };
      world.comms[comm.id] = { ...comm, queued: [], updates: [...comm.updates, update] };
      ids.push(update.id);
    }
    const drafted = ids.map((id) => id.slice(0, id.lastIndexOf('.')));
    if (drafted.length > 0) server.change({ kind: 'comm', ids: drafted });
    return ok({ ids });
  }

  m = pathname.match(/^\/api\/comms\/([^/]+)\/updates\/([^/]+)$/);
  if (m && method === 'PATCH') {
    const comm = world.comms[m[1]!];
    if (!comm) return notFound(`comm ${m[1]}`);
    const update = comm.updates.find((u) => u.id === m![2]);
    if (!update) return notFound(`update ${m[2]}`);
    if (b.content == null && b.sent == null) return error(400, 'invalid', 'Nothing to change');
    if (b.content != null && typeof b.content !== 'string') {
      return error(400, 'invalid', 'content is text');
    }
    if (b.sent != null && b.sent !== true) return error(400, 'invalid', 'sent is true');
    if (update.state === 'sent') {
      return error(400, 'invalid', `Update ${update.id} is already sent`);
    }
    const next: CommUpdate = { ...update };
    if (typeof b.content === 'string') next.content = b.content;
    if (b.sent === true) Object.assign(next, { state: 'sent', sentAt: now() });
    world.comms[comm.id] = {
      ...comm,
      updates: comm.updates.map((u) => (u.id === update.id ? next : u)),
    };
    server.change({ kind: 'comm', ids: [comm.id] });
    return ok({});
  }

  m = pathname.match(/^\/api\/comms\/([^/]+)$/);
  if (m && method === 'PATCH') {
    const comm = world.comms[m[1]!];
    if (!comm) return notFound(`comm ${m[1]}`);
    if (!COMM_EDITABLE.some((k) => b[k] !== undefined && b[k] !== null)) {
      return error(400, 'invalid', 'Nothing to change');
    }
    if (b.title !== undefined && !String(b.title).trim()) {
      return error(400, 'invalid', 'A title is required');
    }
    if (b.closed !== undefined && typeof b.closed !== 'boolean') {
      return error(400, 'invalid', 'closed is true or false');
    }
    const refused = commFieldsError(b, world) ?? codenameError(b, world, comm.id);
    if (refused) return refused;
    const next = { ...comm };
    if (b.title !== undefined) next.title = String(b.title).trim();
    if (b.content !== undefined) next.content = String(b.content);
    if (Array.isArray(b.recipients)) next.recipients = b.recipients as string[];
    if (typeof b.category === 'string') next.category = b.category.trim();
    if (typeof b.project === 'string') next.project = b.project;
    if (typeof b.codename === 'string') next.codename = codenameOf(b.codename);
    // Closing again keeps the first stamp, as `comms.close` does.
    if (b.closed === true && !comm.closedAt) next.closedAt = now();
    if (b.closed === false) next.closedAt = '';
    world.comms[comm.id] = next;
    // A closed comm queues nothing, and a reopened one queues again.
    deriveComms(world);
    server.change({ kind: 'comm', ids: [comm.id] });
    return ok({});
  }

  return error(404, 'unknown_id', `No route ${key}`);
}

/** The comm fields `comm.update` takes, as `COMM_EDITABLE` in `orchestrator/validate.py`. */
const COMM_EDITABLE = [
  'title',
  'content',
  'recipients',
  'category',
  'project',
  'codename',
  'closed',
] as const;

/** A codename in Title Case, or `''` for one that is not one or two words. As `comm_codename.normalise`. */
function codenameOf(raw: string): string {
  const name = raw
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(' ');
  return /^[A-Z][a-z]+( [A-Z][a-z]+)?$/.test(name) ? name : '';
}

/** A new codename's refusal, as `_check_codename`: `''`, or one or two words no other comm uses. */
function codenameError(b: Record<string, unknown>, world: FakeWorld, commId: string) {
  if (b.codename === undefined || b.codename === '') return null;
  if (typeof b.codename !== 'string') return error(400, 'invalid', 'codename is text');
  const name = codenameOf(b.codename);
  if (!name) return error(400, 'invalid', 'A codename is one or two words, letters only');
  const taken = Object.values(world.comms).some(
    (c) => c.id !== commId && c.codename.toLowerCase() === name.toLowerCase(),
  );
  return taken ? error(400, 'invalid', `Codename ${name} is in use by another comm`) : null;
}

const isStrings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((v) => typeof v === 'string');

/** A project's name from its git URL, as `extract_project_name` in `worktree_model.py` reads it. */
function projectNameOf(gitUrl: string): string {
  const url = gitUrl.replace(/\/+$/, '').replace(/\.git$/, '');
  return url.split(/[/:]/).at(-1) ?? url;
}

/** A comm's text fields, `recipients` and `project`, as `_check_comm_fields`. */
function commFieldsError(b: Record<string, unknown>, world: FakeWorld) {
  for (const key of ['content', 'category', 'project'] as const) {
    if (b[key] !== undefined && typeof b[key] !== 'string') {
      return error(400, 'invalid', `${key} is text`);
    }
  }
  if (typeof b.project === 'string' && b.project && !world.projects[b.project]) {
    return notFound(`project ${b.project}`);
  }
  if (b.recipients !== undefined && !isStrings(b.recipients)) {
    return error(400, 'invalid', 'recipients is a list of text');
  }
  return null;
}

/** A task as the fake notebook writes a new one: the fields sent, the rest defaulted. */
function makeNewTask(
  id: TaskId,
  project: string,
  title: string,
  body: Record<string, unknown>,
): Task {
  const str = (name: string) => (body[name] === undefined ? '' : String(body[name]));
  return {
    id,
    notebookId: id.split('/')[1]!,
    project,
    title,
    content: str('content'),
    status: 'todo',
    branch: str('branch'),
    command: str('command'),
    mode: (str('mode') || 'plan') as TaskMode,
    priority: str('priority') || 'medium',
    model: str('model'),
    executeModel: str('executeModel'),
    prs: [],
    postMerge: str('postMerge'),
    sensitive: body.sensitive === true,
    done: false,
    parent: '',
    follows: [],
    actionable: true,
    startedAt: '',
    landing: null,
    comms: [],
    schedule: '',
    trigger: '',
    lastRun: '',
    scheduleZone: '',
    sessions: [],
    log: [],
    created: new Date().toISOString(),
    updated: new Date().toISOString(),
  };
}

/** The foreman's directory, as the fake host names it. */
const FOREMAN_DIR = '/home/fake/.maelstrom/foreman';

/** An agent as the fake host starts one, for a task or for nobody. */
function makeNewAgent(
  agentId: AgentId,
  over: { taskId: TaskId; project: string; model: string; mode: PermissionMode | '' },
): Agent {
  return {
    id: agentId,
    // A started agent is always top-level: only a child of one has these.
    parent: '',
    description: '',
    state: 'idle',
    session: `sess-${agentId}`,
    cwd: '',
    model: over.model,
    permissionMode: over.mode,
    waitingOn: '',
    lastMessage: '',
    lastMessageAt: '',
    lastNote: '',
    lastNoteAt: '',
    startedAt: '',
    costUsd: 0,
    totalTokens: 0,
    subagentTokens: 0,
    contextTokens: 0,
    lastRequestAt: '',
    taskId: over.taskId,
    project: over.project,
    worktreeId: '',
    exitCode: null,
    pendingRequestIds: [],
    pid: null,
    backgroundShells: [],
    harness: 'claude',
    host: '',
    parentUrl: '',
    foreman: false,
  };
}

/** The server's excerpt: lines `start`..`end` of `text`, clipped to the file and the line cap. */
function excerptOf(
  rev: string,
  path: string,
  text: string,
  start: string | null,
  end: string | null,
): FileExcerpt {
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  const first = Math.max(Number(start ?? 1) || 1, 1);
  const wanted = Math.min(end ? Number(end) : lines.length, lines.length);
  const last = Math.min(wanted, first + EXCERPT_LINE_CAP - 1);
  return {
    rev,
    path,
    // The server's one language server reads Python.
    navigable: path.endsWith('.py'),
    total: lines.length,
    truncated: last < wanted,
    span: {
      range: { start: first, end: Math.max(last, first - 1) },
      lines: lines.slice(first - 1, last).map((t, i) => ({
        kind: 'context',
        text: t,
        oldLine: first + i,
        newLine: first + i,
      })),
    },
  };
}

/** The server's `MAX_LINES_PER_FILE`. */
const EXCERPT_LINE_CAP = 5000;
