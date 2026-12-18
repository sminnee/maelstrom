import styles from './meta.module.css';

/**
 * A task id, in mono, in the code-number colour. With `onToggle`, the id is a
 * toggle button, and `pressed` is its state.
 */
export function TaskId({
  id,
  onToggle,
  pressed = false,
}: {
  id: string;
  onToggle?: () => void;
  pressed?: boolean;
}) {
  if (!onToggle) return <span className={styles.taskId}>{id}</span>;
  return (
    <button
      type="button"
      className={styles.taskId}
      aria-pressed={pressed}
      title={pressed ? 'Clear the Search' : 'Search for this task and its children'}
      onClick={onToggle}
    >
      {id}
    </button>
  );
}
