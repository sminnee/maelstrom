import { useWorld } from '../api/useWorld';
import { useUnitOperation } from '../console/useConsole';
import { useSyncWorktree } from '../api/worktrees';
import type { Worktree } from '../protocol/entities';
import { worktreePr, type PrReading } from '../selectors/cardPr';
import { changesTab } from '../selectors/tabs';
import { trackedAgents } from '../selectors/worktrees';
import { PanelLink } from '../shell/PanelLink';
import { PrChip } from '../shell/PrChip';
import { AppButton } from '../ui/AppButton';
import { Icon } from '../ui/Icon';
import { Menu, type MenuGroup } from '../ui/Menu';
import { useWorktreeMenuParts, worktreeGroups } from './useWorktreeMenuParts';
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
 * The **Task bar** of a tab with no one node draws two named actions and a menu of the rest.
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
      <PrChip pr={pr ?? undefined} className={chipClassName} />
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

/**
 * The worktree menu of the **Task bar**: the dev env, cmux, the env, auto-merge and the merge, then the
 * close actions, each ending with its confirm, in two columns. The named actions of the bar, Changes and
 * Sync, are not in it; the other two sync modes are.
 */
export function WorktreeMenu({ worktree }: { worktree: Worktree }) {
  return (
    <Menu
      label="Worktree actions"
      groups={worktreeGroups(useWorktreeMenuParts(worktree), false)}
      columns
    />
  );
}

/**
 * The named actions of the **Task bar** of a tab with no one node: Changes, with the count of dirty files, and Sync. A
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

/** Why a worktree item is held while an operation runs on the worktree. */
const OPERATION_RUNS = 'An operation runs on this worktree.';

/**
 * The one menu of a narrow screen's side sheet: the `lead` groups, such as a session's actions,
 * then Sync and the other sync modes, then the worktree's groups. Changes is not in it: it is
 * the node tab. While an operation runs on the worktree, its items are held; the lead's stay live.
 */
export function SheetMenu({
  worktree,
  lead = [],
}: {
  worktree: Worktree | undefined;
  lead?: MenuGroup[];
}) {
  const parts = useWorktreeMenuParts(worktree);
  const op = useUnitOperation({ worktreeId: worktree?.id ?? '' });
  const running = worktree !== undefined && op?.state === 'running';
  const held = (group: MenuGroup): MenuGroup => ({
    ...group,
    items: group.items.map((item) => ({ ...item, disabled: true, detail: OPERATION_RUNS })),
  });
  const own = worktreeGroups(parts, true);
  const groups = [...lead, ...(running ? own.map(held) : own)];
  if (groups.length === 0) return null;
  return <Menu label="More actions" text="More actions" groups={groups} />;
}
