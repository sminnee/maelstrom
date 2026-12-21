import type { Worktree } from '../protocol/entities';
import { runningServices, webFacingServices } from '../selectors/lozenges';
import { devEnvTab } from '../selectors/tabs';
import { PanelLink } from './PanelLink';
import styles from './DevEnvLozenge.module.css';

/** The **Dev env lozenge**: see CONTEXT.md. Its label names every running service, web-facing or not. */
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
  const web = webFacingServices(worktree);
  const first = web[0];
  const body = (
    <>
      dev env
      {web.length > 1 && <span className={styles.count}>{web.length}</span>}
    </>
  );
  if (!interactive || !first) {
    return (
      <span className={`${styles.chip} ${className}`} aria-label={label} title={label}>
        {body}
      </span>
    );
  }
  return (
    <PanelLink
      tab={devEnvTab(worktree.id, first.name)}
      external={first.url}
      className={`${styles.chip} ${styles.link} ${className}`}
      icon={false}
      aria-label={`${label}, open the dev env`}
    >
      {body}
    </PanelLink>
  );
}
