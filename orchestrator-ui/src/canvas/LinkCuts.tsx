import { memo, useState } from 'react';
import { useUpdateTask } from '../api/tasks';
import type { TaskId } from '../protocol/ids';
import { followsAfterDisconnect } from '../selectors/follows';
import { AppButton } from '../ui/AppButton';
import type { LinkCut, Stop } from './lanes';
import styles from './LinkCuts.module.css';

/**
 * The **Link cut** of each drawn link: a wide hit path over the link, and a × at its cut
 * point. A follower whose task did not load has no cut. See "Canvas" in
 * docs/dev/orchestrator-ui.md.
 */
export const LinkCuts = memo(function LinkCuts({
  cuts,
  byId,
  width,
  height,
}: {
  cuts: LinkCut[];
  byId: ReadonlyMap<string, Stop>;
  width: number;
  height: number;
}) {
  const [hovered, setHovered] = useState<string | null>(null);
  const update = useUpdateTask();
  const live = cuts.filter((c) => byId.get(c.follower)?.node.task);
  const shown = live.find((c) => c.id === hovered);
  return (
    <>
      <svg className={styles.svg} width={width} height={height} aria-hidden="true">
        {shown && <path className={styles.hovered} d={shown.d} />}
        {live.map((c) => (
          <path
            key={c.id}
            className={styles.hit}
            d={c.d}
            data-testid="link-hit"
            data-link={c.id}
            onPointerEnter={() => setHovered(c.id)}
            onPointerLeave={() => setHovered((h) => (h === c.id ? null : h))}
          />
        ))}
      </svg>
      {live.map((c) => {
        const task = byId.get(c.follower)!.node.task!;
        const followed = byId.get(c.followed)?.node.task?.title ?? c.followed;
        return (
          <AppButton
            key={c.id}
            variant="quiet"
            className={styles.cut}
            style={{ left: c.at.x, top: c.at.y }}
            data-visible={c.id === hovered || undefined}
            data-no-pan
            // The default "Failed" overflows a 16 px circle; `title` carries the message.
            errorChildren="!"
            aria-label={`Cut the link from ${task.title} to ${followed}`}
            onPointerEnter={() => setHovered(c.id)}
            onPointerLeave={() => setHovered((h) => (h === c.id ? null : h))}
            onClick={() =>
              update.mutateAsync({
                taskId: task.id,
                fields: { follows: followsAfterDisconnect(task.follows, c.followed as TaskId) },
              })
            }
          >
            ×
          </AppButton>
        );
      })}
    </>
  );
});
