import { useClient } from '../api/client';
import { useMergeMergeRequest, useRebaseMergeRequest, useRetryMergeRequest } from '../api/tasks';
import { useWorld } from '../api/useWorld';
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
import { worktreePr, type PrReading } from '../selectors/cardPr';
import { changesTab } from '../selectors/tabs';
import { isMain, trackedAgents } from '../selectors/worktrees';
import { PanelLink } from '../shell/PanelLink';
import { PrChip } from '../shell/PrChip';
import { AppButton } from '../ui/AppButton';
import { Icon } from '../ui/Icon';
import { Menu, type MenuGroup, type MenuItem } from '../ui/Menu';
import { useDevEnvItems } from './useDevEnvItems';
import { removeConfirm, shelveConfirm, trashConfirm } from './closeConfirms';
import { CloseControl } from './CloseControl';
import { AutoMergeControl } from './AutoMergeControl';
import { CmuxControl } from './CmuxControl';
import { DevEnvLinks } from './DevEnvLinks';
import { EnvControl } from './EnvControl';
import { MergeControl } from './MergeControl';
import { SyncControl } from './SyncControl';

/**
 * A worktree's controls. The worktree table and the worktree area draw them in two pieces,
 * so a surface can lay them out on two rows: the links out of it, and the commands on it.
 * The panel's worktree bar draws two named actions and a menu of the rest.
 */

/**
 * The changes, the PR, the dev env and the cmux pane. `pr` is the PR to show,
 * `null` for none, and defaults to the worktree's own; a card passes
 * `cardPr`'s pick.
 */
export function WorktreeLinks({
  worktree,
  pr = worktreePr(worktree),
  chipClassName,
}: {
  worktree: Worktree | undefined;
  pr?: PrReading | null;
  /** For the PR chip: the narrow detail screen gives it a row. */
  chipClassName?: string;
}) {
  return (
    <>
      {worktree && !worktree.isClosed && (
        <PanelLink tab={changesTab(worktree.id)}>Changes</PanelLink>
      )}
      <PrChip pr={pr ?? undefined} size="large" className={chipClassName} />
      <DevEnvLinks worktree={worktree} />
      <CmuxControl worktree={worktree} />
    </>
  );
}

/**
 * Merge, sync, env and the close control. A closed worktree has nothing to
 * merge, sync or start, so it gets the close control alone. While an agent
 * runs in the worktree, `busyClose` says what the close does: `hold` draws it
 * disabled, `hide` leaves it out — see `docs/dev/orchestrator-ui.md`, "The
 * worktree area".
 */
export function WorktreeCommands({
  worktree,
  busyClose = 'hold',
}: {
  worktree: Worktree | undefined;
  busyClose?: 'hold' | 'hide';
}) {
  const { world } = useWorld();
  if (!worktree) return null;
  if (worktree.isClosed) return <CloseControl worktree={worktree} />;
  const busy = trackedAgents(world, worktree.id).length > 0;
  return (
    <>
      <MergeControl worktree={worktree} />
      <AutoMergeControl worktree={worktree} />
      <SyncControl worktree={worktree} />
      <EnvControl worktree={worktree} />
      {!(busy && busyClose === 'hide') && <CloseControl worktree={worktree} />}
    </>
  );
}

/** Why a command on the PR is held: the local branch is not the PR head. */
const DIFFERS = 'The local branch differs from the PR. Sync it first.';

/** The **PR states** in which GitHub has not yet said ready, nor said it will not be. */
const AUTO_MERGE_WAITING: readonly (PrState | '')[] = [
  'ci-running',
  'unknown',
  'checks-unreadable',
];

/**
 * The worktree bar's menu: the dev env, cmux, the env, auto-merge and the merge, then the
 * close actions, each ending with its confirm. The named actions of the bar, Changes and
 * Sync, are not in it; the other two sync modes are.
 */
export function WorktreeMenu({ worktree }: { worktree: Worktree }) {
  const groups = useWorktreeMenuGroups(worktree);
  return <Menu label="Worktree actions" groups={groups} />;
}

function useWorktreeMenuGroups(worktree: Worktree): MenuGroup[] {
  const { world } = useWorld();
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
  const target = { worktreeId: worktree.id };
  const devEnv = useDevEnvItems(worktree);

  const running = trackedAgents(world, worktree.id).length;
  const held: Pick<MenuItem, 'disabled' | 'detail'> =
    running > 0
      ? {
          disabled: true,
          detail: `${running} ${running === 1 ? 'agent' : 'agents'} still running in ${worktree.nato}`,
        }
      : {};
  const deleteItem: MenuItem = {
    label: 'Delete',
    processing: 'Deleting…',
    // The remove stops any agent itself, and a closed worktree has none.
    ...(worktree.isClosed ? {} : held),
    confirm: removeConfirm(worktree),
    onSelect: () => remove.mutateAsync(target),
  };
  if (worktree.isClosed) return [{ items: [deleteItem] }];

  const open = [...devEnv];
  if (client && (client.local || client.host)) {
    const ssh = ownerOf(worktree.id) !== client.host;
    open.push({
      label: 'Open in cmux',
      processing: 'Opening…',
      detail: ssh ? `SSH to ${worktree.sshTarget}` : undefined,
      onSelect: async () => {
        const shellUrl =
          !ssh && worktree.shellUrl
            ? worktree.shellUrl
            : (await terminal.mutateAsync({ worktreeId: worktree.id, ssh })).shellUrl;
        window.location.assign(shellUrl);
      },
    });
  }

  const envAct =
    (action: 'start' | 'stop' | 'restart', service?: string): MenuItem['onSelect'] =>
    () =>
      env.mutateAsync({ worktreeId: worktree.id, action, service });
  const state = worktree.env?.state ?? 'stopped';
  const envItems: MenuItem[] = [
    ...(state !== 'running'
      ? [{ label: 'Start the env', processing: 'Starting…', onSelect: envAct('start') }]
      : []),
    ...(state !== 'stopped'
      ? [
          { label: 'Stop the env', processing: 'Stopping…', onSelect: envAct('stop') },
          { label: 'Restart the env', processing: 'Restarting…', onSelect: envAct('restart') },
        ]
      : []),
    ...(worktree.env?.services ?? [])
      .filter((s) => s.optional)
      .map((s): MenuItem => ({
        label: `${s.running ? 'Stop' : 'Start'} ${s.name}`,
        processing: `${s.running ? 'Stopping' : 'Starting'} ${s.name}…`,
        onSelect: envAct(s.running ? 'stop' : 'start', s.name),
      })),
  ];

  const syncItems: MenuItem[] = isMain(worktree)
    ? []
    : [
        {
          label: 'Sync and squash',
          processing: 'Squashing…',
          onSelect: () => sync.mutateAsync({ worktreeId: worktree.id, mode: 'squash' }),
        },
        {
          label: 'Sync and autorepair',
          processing: 'Syncing…',
          onSelect: () => sync.mutateAsync({ worktreeId: worktree.id, mode: 'autorepair' }),
        },
      ];

  const pr: MenuItem[] = [];
  const mr = worktree.mergeRequest;
  if (mr) {
    if (mr.status === 'passed')
      pr.push({
        label: 'Merge',
        processing: 'Merging…',
        confirm: {
          question: `Merge ${mr.id} at ${mr.sha.slice(0, 7)} into main?`,
          confirm: 'Merge',
        },
        onSelect: () => mergeMr.mutateAsync({ taskId: mr.task, sha: mr.sha }),
      });
    if (mr.status === 'stale')
      pr.push({
        label: 'Rebase and rebuild',
        detail: 'main moved since the submit. The agent rebases and submits again.',
        onSelect: () => rebaseMr.mutateAsync({ taskId: mr.task }),
      });
    if (mr.status === 'failed')
      pr.push({
        label: 'Rebuild',
        detail: `Run the gates again on ${mr.sha.slice(0, 7)}`,
        onSelect: () => retryMr.mutateAsync({ taskId: mr.task }),
      });
  } else if (worktree.prNumber && !worktree.prDraft) {
    const differs = worktree.prMatch === 'differ';
    const on = worktree.prAutoMerge;
    const autoMerge =
      worktree.prAutoMergeAllowed &&
      ((on && worktree.prState !== 'merged') || AUTO_MERGE_WAITING.includes(worktree.prState));
    if (autoMerge)
      pr.push({
        label: on ? 'Turn auto-merge off' : 'Turn auto-merge on',
        disabled: !on && differs,
        detail: !on && differs ? DIFFERS : 'GitHub merges the PR when its checks pass.',
        onSelect: () => setAutoMerge.mutateAsync({ worktreeId: worktree.id, on: !on }),
      });
    if (worktree.prState === 'ready')
      pr.push({
        label: `Merge PR #${worktree.prNumber}`,
        processing: 'Merging…',
        disabled: differs,
        detail: differs ? DIFFERS : undefined,
        confirm: { question: `Merge PR #${worktree.prNumber} into main?`, confirm: 'Merge' },
        onSelect: () => mergePr.mutateAsync(target),
      });
  }

  // `_main` never closes.
  const ending: MenuItem[] = isMain(worktree)
    ? []
    : [
        {
          label: 'Close',
          processing: 'Closing…',
          ...held,
          onSelect: () => close.mutateAsync(target),
        },
        {
          label: 'Shelve',
          processing: 'Shelving…',
          ...held,
          confirm: shelveConfirm(worktree),
          onSelect: () => shelve.mutateAsync(target),
        },
        {
          label: 'Trash',
          processing: 'Trashing…',
          ...held,
          confirm: trashConfirm(worktree),
          onSelect: () => trash.mutateAsync(target),
        },
        deleteItem,
      ];

  return [
    { heading: 'Open', items: open },
    { heading: 'Env', items: envItems },
    { heading: 'Branch', items: [...syncItems, ...pr] },
    { heading: 'Close', items: ending },
  ].filter((g) => g.items.length > 0);
}

/**
 * The worktree bar's named actions: Changes, with the count of dirty files, and Sync. A
 * closed worktree has neither.
 */
export function WorktreeActions({
  worktree,
  className,
}: {
  worktree: Worktree;
  /** The look of a quiet action, from the bar. */
  className?: string;
}) {
  const sync = useSyncWorktree();
  if (worktree.isClosed) return null;
  return (
    <>
      <PanelLink
        tab={changesTab(worktree.id)}
        icon={false}
        className={className}
        aria-label={worktree.dirtyFiles > 0 ? `Changes, ${worktree.dirtyFiles} files` : 'Changes'}
      >
        <Icon name="changes" />
        Changes
        {worktree.dirtyFiles > 0 && <b>{worktree.dirtyFiles}</b>}
      </PanelLink>
      <AppButton
        variant="quiet"
        icon={<Icon name="sync" />}
        processingChildren="Syncing…"
        onClick={() => sync.mutateAsync({ worktreeId: worktree.id, mode: 'plain' })}
      >
        Sync
      </AppButton>
    </>
  );
}
