import { useClient, type ClientBody } from '../api/client';
import { useMergeMergeRequest, useRebaseMergeRequest, useRetryMergeRequest } from '../api/tasks';
import { useWorldSelect } from '../api/worldStore';
import {
  useCloseWorktree,
  useCreateWorktreeTerminal,
  useEnvWorktree,
  useForceCloseWorktree,
  useMergePullRequest,
  useRemoveWorktree,
  useSetAutoMerge,
  useSyncWorktree,
  useTrashWorktree,
} from '../api/worktrees';
import type { PrState, Worktree } from '../protocol/entities';
import { ownerOf } from '../protocol/ids';
import { isMain, trackedAgents } from '../selectors/worktrees';
import type { MenuGroup, MenuItem } from '../ui/Menu';
import { removeConfirm, shelveConfirm, trashConfirm } from './closeConfirms';
import { useDevEnvItems } from './useDevEnvItems';

/** Why a command on the PR is held: the local branch is not the PR head. */
const DIFFERS = 'The local branch differs from the PR. Sync it first.';

/** The **PR states** in which GitHub has not yet said ready, nor said it will not be. */
const AUTO_MERGE_WAITING: readonly (PrState | '')[] = [
  'ci-running',
  'unknown',
  'checks-unreadable',
];

/** The menu items of a worktree, by what each acts on. A part with nothing to act on is empty. */
export interface WorktreeMenuParts {
  /** "Open the dev env", one for each running service. */
  devEnv: MenuItem[];
  cmux: MenuItem[];
  /** "Start the env", when the env does not run. */
  envStart: MenuItem[];
  /** Stop and restart the env, then each optional service. */
  env: MenuItem[];
  /** The plain Sync. */
  syncPlain: MenuItem[];
  /** The two sync modes that are not the plain Sync. */
  sync: MenuItem[];
  autoMerge: MenuItem[];
  /** The merge of the PR, or the next action of the **Merge request**. */
  merge: MenuItem[];
  /** Close, Shelve, Trash and Delete. A closed worktree has Delete alone. */
  close: MenuItem[];
}

/** The sync modes past the plain Sync, in menu order: the words after "Sync and". */
const SYNC_MODES = [{ mode: 'squash', words: 'squash', processing: 'Squashing…' }] as const;

/** The plain Sync, then each other sync mode as its option: "and squash". */
export const syncItems = (parts: WorktreeMenuParts): MenuItem[] => [
  ...parts.syncPlain,
  ...parts.sync.map((item, i) => ({ ...item, label: `and ${SYNC_MODES[i]!.words}`, sub: true })),
];

/**
 * The worktree's menu groups: Open, Env, Branch and Close. With `syncGroup`, Sync and its modes
 * lead as a group of their own; without it, the Task bar names Sync, and the other modes are in
 * Branch. In a menu with columns, Branch and Close are the second column: what changes the
 * work, beside what opens it.
 */
export function worktreeGroups(parts: WorktreeMenuParts, syncGroup: boolean): MenuGroup[] {
  return [
    ...(syncGroup ? [{ heading: 'Sync', items: syncItems(parts) }] : []),
    { heading: 'Open', items: [...parts.devEnv, ...parts.cmux] },
    { heading: 'Env', items: [...parts.envStart, ...parts.env] },
    {
      heading: 'Branch',
      items: [...(syncGroup ? [] : parts.sync), ...parts.autoMerge, ...parts.merge],
      column: 2 as const,
    },
    { heading: 'Close', items: parts.close, column: 2 as const },
  ].filter((g) => g.items.length > 0);
}

/** Whether auto-merge can change now: the PR allows it, and GitHub has not yet said ready. */
export function autoMergeApplies(worktree: Worktree | undefined): boolean {
  if (!worktree || worktree.isClosed || worktree.mergeRequest) return false;
  if (!worktree.prNumber || worktree.prDraft || !worktree.prAutoMergeAllowed) return false;
  return (
    (worktree.prAutoMerge && worktree.prState !== 'merged') ||
    AUTO_MERGE_WAITING.includes(worktree.prState)
  );
}

/**
 * Whether the worktree has a merge action: the merge of a ready PR, or the next action of its
 * **Merge request**. `parts.merge` holds an item exactly when this holds.
 */
export function mergeApplies(worktree: Worktree | undefined): boolean {
  if (!worktree || worktree.isClosed) return false;
  const mr = worktree.mergeRequest;
  if (mr) return mr.status === 'passed' || mr.status === 'stale' || mr.status === 'failed';
  return !!worktree.prNumber && !worktree.prDraft && worktree.prState === 'ready';
}

/**
 * The menu items of `worktree`. The worktree menu and the **Stage tools** menu both
 * draw them, so the two cannot drift on what an item does.
 */
export function useWorktreeMenuParts(worktree: Worktree | undefined): WorktreeMenuParts {
  const running = useWorldSelect((w) => (worktree ? trackedAgents(w, worktree.id).length : 0));
  const { data: client } = useClient();
  const terminal = useCreateWorktreeTerminal();
  const env = useEnvWorktree();
  const sync = useSyncWorktree();
  const setAutoMerge = useSetAutoMerge();
  const mergePr = useMergePullRequest();
  const mergeMr = useMergeMergeRequest();
  const rebaseMr = useRebaseMergeRequest();
  const retryMr = useRetryMergeRequest();
  const close = useCloseWorktree();
  const shelve = useForceCloseWorktree();
  const trash = useTrashWorktree();
  const remove = useRemoveWorktree();
  const devEnv = useDevEnvItems(worktree);
  const parts: WorktreeMenuParts = {
    devEnv: [],
    cmux: [],
    envStart: [],
    env: [],
    syncPlain: [],
    sync: [],
    autoMerge: [],
    merge: [],
    close: [],
  };
  if (!worktree) return parts;
  const target = { worktreeId: worktree.id };

  const held: Pick<MenuItem, 'disabled' | 'detail'> =
    running > 0
      ? {
          disabled: true,
          detail: `${running} ${running === 1 ? 'agent' : 'agents'} still running in ${worktree.nato}`,
        }
      : {};
  const deleteItem: MenuItem = {
    label: 'Delete',
    icon: 'close',
    processing: 'Deleting…',
    // The remove stops any agent itself, and a closed worktree has none.
    ...(worktree.isClosed ? {} : held),
    confirm: removeConfirm(worktree),
    onSelect: () => remove.mutateAsync(target),
  };
  if (worktree.isClosed) return { ...parts, close: [deleteItem] };

  parts.devEnv = devEnv.map((item) => ({ ...item, icon: 'external' }));
  if (canCmux(client)) {
    const ssh = ownerOf(worktree.id) !== client.host;
    parts.cmux = [
      {
        label: 'Open in cmux',
        icon: 'terminal',
        processing: 'Opening…',
        onSelect: async () => {
          const shellUrl =
            !ssh && worktree.shellUrl
              ? worktree.shellUrl
              : (await terminal.mutateAsync({ worktreeId: worktree.id, ssh })).shellUrl;
          window.location.assign(shellUrl);
        },
      },
    ];
  }

  const envAct =
    (action: 'start' | 'stop' | 'restart', service?: string): MenuItem['onSelect'] =>
    () =>
      env.mutateAsync({ worktreeId: worktree.id, action, service });
  const state = worktree.env?.state ?? 'stopped';
  if (state !== 'running')
    parts.envStart = [
      { label: 'Start the env', icon: 'play', processing: 'Starting…', onSelect: envAct('start') },
    ];
  parts.env = [
    ...(state !== 'stopped'
      ? [
          {
            label: 'Stop the env',
            icon: 'stop' as const,
            processing: 'Stopping…',
            onSelect: envAct('stop'),
          },
          {
            label: 'Restart the env',
            icon: 'sync' as const,
            processing: 'Restarting…',
            onSelect: envAct('restart'),
          },
        ]
      : []),
    ...(worktree.env?.services ?? [])
      .filter((s) => s.optional)
      .map((s): MenuItem => ({
        label: `${s.running ? 'Stop' : 'Start'} ${s.name}`,
        icon: s.running ? 'stop' : 'play',
        processing: `${s.running ? 'Stopping' : 'Starting'} ${s.name}…`,
        onSelect: envAct(s.running ? 'stop' : 'start', s.name),
      })),
  ];

  if (!isMain(worktree)) {
    parts.syncPlain = [
      {
        label: 'Sync',
        icon: 'sync',
        processing: 'Syncing…',
        onSelect: () => sync.mutateAsync({ worktreeId: worktree.id, mode: 'plain' }),
      },
    ];
    parts.sync = SYNC_MODES.map(({ mode, words, processing }) => ({
      label: `Sync and ${words}`,
      icon: 'sync' as const,
      processing,
      onSelect: () => sync.mutateAsync({ worktreeId: worktree.id, mode }),
    }));
  }

  const mr = worktree.mergeRequest;
  if (mr) {
    if (mr.status === 'passed')
      parts.merge.push({
        label: 'Merge',
        icon: 'merge',
        processing: 'Merging…',
        confirm: {
          question: `Merge ${mr.id} at ${mr.sha.slice(0, 7)} into main?`,
          confirm: 'Merge',
        },
        onSelect: () => mergeMr.mutateAsync({ taskId: mr.task, sha: mr.sha }),
      });
    if (mr.status === 'stale')
      parts.merge.push({
        label: 'Rebase and rebuild',
        icon: 'sync',
        detail: 'main moved since the submit. The agent rebases and submits again.',
        onSelect: () => rebaseMr.mutateAsync({ taskId: mr.task }),
      });
    if (mr.status === 'failed')
      parts.merge.push({
        label: 'Rebuild',
        icon: 'sync',
        detail: `Run the gates again on ${mr.sha.slice(0, 7)}`,
        onSelect: () => retryMr.mutateAsync({ taskId: mr.task }),
      });
  } else if (worktree.prNumber && !worktree.prDraft) {
    const differs = worktree.prMatch === 'differ';
    const on = worktree.prAutoMerge;
    if (autoMergeApplies(worktree))
      parts.autoMerge.push({
        label: on ? 'Turn auto-merge off' : 'Turn auto-merge on',
        icon: 'merge',
        disabled: !on && differs,
        detail: !on && differs ? DIFFERS : 'GitHub merges the PR when its checks pass.',
        onSelect: () => setAutoMerge.mutateAsync({ worktreeId: worktree.id, on: !on }),
      });
    if (mergeApplies(worktree))
      parts.merge.push({
        label: `Merge PR #${worktree.prNumber}`,
        icon: 'merge',
        processing: 'Merging…',
        disabled: differs,
        detail: differs ? DIFFERS : undefined,
        confirm: { question: `Merge PR #${worktree.prNumber} into main?`, confirm: 'Merge' },
        onSelect: () => mergePr.mutateAsync(target),
      });
  }

  // `_main` never closes.
  if (!isMain(worktree))
    parts.close = [
      {
        label: 'Close',
        icon: 'close',
        processing: 'Closing…',
        ...held,
        onSelect: () => close.mutateAsync(target),
      },
      {
        label: 'Shelve',
        icon: 'close',
        processing: 'Shelving…',
        ...held,
        confirm: shelveConfirm(worktree),
        onSelect: () => shelve.mutateAsync(target),
      },
      {
        label: 'Trash',
        icon: 'close',
        processing: 'Trashing…',
        ...held,
        confirm: trashConfirm(worktree),
        onSelect: () => trash.mutateAsync(target),
      },
      deleteItem,
    ];

  return parts;
}

/** Whether this browser is on a host whose cmux the server can reach. */
export function canCmux(client: ClientBody | undefined): client is ClientBody {
  return !!client && (client.local || !!client.host);
}
