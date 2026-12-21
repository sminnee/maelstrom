import type { Worktree } from '../protocol/entities';
import { runningServices } from '../selectors/lozenges';
import { devEnvTab } from '../selectors/tabs';
import { PanelLink } from './PanelLink';
import styles from './DevEnvLozenge.module.css';

/**
 * The **Dev env lozenge**: see CONTEXT.md. A pill in the env tone that says the worktree's
 * dev env runs, with the count of running services inset when more than one runs. It
 * opens the dev env tab of the first web-facing service, when one runs.
 */
export function DevEnvLozenge({
  worktree,
  interactive = true,
  className = '',
}: {
  worktree: Worktree;
  className?: string;
  /** False inside a link or a button, which may not nest one. */
  interactive?: boolean;
}) {
  const running = runningServices(worktree);
  if (running.length === 0) return null;
  const label = `dev env running: ${running.map((s) => s.name).join(', ')}`;
  const body = (
    <>
      dev env
      {running.length > 1 && <span className={styles.count}>{running.length}</span>}
    </>
  );
  const web = running.find((s) => s.url);
  if (!interactive || !web) {
    return (
      <span className={`${styles.chip} ${className}`} aria-label={label} title={label}>
        {body}
      </span>
    );
  }
  return (
    <PanelLink
      tab={devEnvTab(worktree.id, web.name)}
      external={web.url}
      className={`${styles.chip} ${styles.link} ${className}`}
      icon={false}
      aria-label={`${label}, open the dev env`}
    >
      {body}
    </PanelLink>
  );
}
