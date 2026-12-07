import { useWorld } from '../api/useWorld';
import { useEditor } from '../nav/useOverlays';
import type { Worktree } from '../protocol/entities';
import { worktreeWork } from '../selectors/worktreeTabs';
import { actionIcon } from '../ui/actionIcons';
import { TaskId } from '../ui/meta/TaskId';
import { useAnchorName } from '../ui/useAnchorName';
import { usePopoverMenu } from '../ui/usePopoverMenu';
import menuStyles from '../ui/popoverMenu.module.css';
import styles from './TaskLink.module.css';

/**
 * The **Task bar**'s way to the task dialog when the tab in view has no one node. One task
 * shows its id, with its title as the hover text; several show `N tasks ▾` and a menu of them;
 * none show nothing. The dialog has Edit and the status control, so the bar does not repeat
 * them.
 */
export function TaskLink({ worktree }: { worktree: Worktree }) {
  const { world } = useWorld();
  const { open } = useEditor();
  const menu = usePopoverMenu();
  const { anchorStyle } = useAnchorName();
  const tasks = worktreeWork(world, worktree).flatMap((w) => w.task ?? []);
  const only = tasks.length === 1 ? tasks[0] : undefined;

  if (only)
    return (
      <button
        type="button"
        className={styles.link}
        title={only.title}
        aria-label={`${only.notebookId || only.id} ${only.title}`}
        onClick={() => open(only.id)}
      >
        <TaskId id={only.notebookId || only.id} />
      </button>
    );
  if (tasks.length === 0) return null;
  return (
    <>
      <button
        {...menu.triggerProps}
        type="button"
        className={`${styles.link} ${styles.trigger}`}
        style={anchorStyle}
      >
        {tasks.length} tasks
        {actionIcon('disclose')}
      </button>
      <div {...menu.menuProps} className={`${menuStyles.menu} ${styles.menu}`} style={anchorStyle}>
        {tasks.map((task) => (
          <button
            key={task.id}
            type="button"
            role="menuitem"
            tabIndex={-1}
            className={`${menuStyles.item} ${styles.item}`}
            onClick={() => {
              menu.close();
              open(task.id);
            }}
          >
            <TaskId id={task.notebookId || task.id} />
            <span className="truncate">{task.title}</span>
          </button>
        ))}
      </div>
    </>
  );
}
