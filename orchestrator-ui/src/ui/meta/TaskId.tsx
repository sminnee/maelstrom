import styles from './meta.module.css';

/** A task id, in mono, in the code-number colour. */
export function TaskId({ id }: { id: string }) {
  return <span className={styles.taskId}>{id}</span>;
}
