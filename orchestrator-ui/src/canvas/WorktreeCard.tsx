import type { Worktree } from '../protocol/entities';
import { useOwnHost } from '../api/host';
import { worktreeHost, worktreeName } from '../selectors/worktrees';
import { WorktreeName } from '../ui/meta/WorktreeChip';
import { useNewWork } from '../nav/useOverlays';
import { CollapseButton } from './CollapseButton';
import { useCardOperation } from '../console/useConsole';
import { endedBadly, unitWords } from '../selectors/operations';
import { CommandSet } from '../ui/CommandSet';
import { StepMeter } from '../ui/StepMeter';
import { NextChains } from '../worktrees/NextChains';
import { AppButton } from '../ui/AppButton';
import { WorktreeSection } from '../worktrees/WorktreeSection';
import { CanvasCard } from './CanvasCard';
import { actionIcon } from '../ui/actionIcons';
import styles from './WorktreeCard.module.css';

/** A card grows from the label that opens it. */
const FROM = { width: 120, height: 24 };

/** The accessible name of a Worktree card. */
export const worktreeCardLabel = (worktree: Worktree, name: string) =>
  `Worktree ${worktree.project} ${name}`;

/**
 * The **Worktree card** on the canvas: a worktree's controls, for a worktree
 * with a node and for one with none.
 */
export function WorktreeCard({
  worktree,
  position,
  open,
  onClosed,
}: {
  worktree: Worktree;
  position: { x: number; y: number };
  open: boolean;
  onClosed: () => void;
}) {
  const name = worktreeName(worktree, useOwnHost().idPrefix);
  return (
    <CanvasCard
      label={worktreeCardLabel(worktree, name)}
      className={styles.card}
      position={position}
      from={FROM}
      open={open}
      onClosed={onClosed}
    >
      <WorktreeCardBody worktree={worktree} open={open} />
    </CanvasCard>
  );
}

/**
 * What a Worktree card holds, in any frame: the node card's worktree area
 * under a header, plus the one thing a node card has no need of: starting a
 * free agent here. `open` is false while the frame animates shut.
 */
export function WorktreeCardBody({ worktree, open }: { worktree: Worktree; open: boolean }) {
  const newWork = useNewWork();
  const op = useCardOperation({ worktreeId: worktree.id }, open);
  const host = worktreeHost(worktree, useOwnHost().idPrefix);
  return (
    <>
      <header className={styles.header}>
        <div className={styles.titleBlock}>
          <h2 className={styles.title}>
            <WorktreeName name={worktree.nato} host={host} />
          </h2>
          <span className={styles.project}>{worktree.project}</span>
        </div>
        <CollapseButton />
      </header>
      {op && (
        <div className={styles.operation} data-ended={endedBadly(op) || undefined}>
          <StepMeter op={op} />
          <span className="wrap">{unitWords(op)}</span>
        </div>
      )}
      {op?.state === 'refused' && op.kind === 'close' && <NextChains worktreeId={worktree.id} />}
      <CommandSet disabled={op?.state === 'running'}>
        <WorktreeSection worktree={worktree} />
        {!worktree.isClosed && (
          <div className={styles.commands}>
            <AppButton
              variant="ink"
              icon={actionIcon('freeAgent')}
              disabled={!worktree.branch}
              title={worktree.branch ? undefined : 'A detached worktree has no branch to start on'}
              onClick={() => {
                // The form is the one thing open: the card would sit behind it, so
                // opening on a seed closes it.
                newWork.open({
                  kind: 'agent',
                  project: worktree.project,
                  branch: worktree.branch,
                });
              }}
            >
              Start free agent
            </AppButton>
          </div>
        )}
      </CommandSet>
    </>
  );
}
