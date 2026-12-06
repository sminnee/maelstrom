import { useNewBuild } from '../live/newBuild';
import { useAppStore } from '../store/store';
import { AppButton } from '../ui/AppButton';
import styles from './ConnectionBanner.module.css';

/** Says when the server has a New build. The page reloads only when the user clicks Reload. */
export function NewBuildBanner() {
  const isNew = useNewBuild(useAppStore((s) => s.connection));
  if (!isNew) return null;
  return (
    <div className={styles.banner} role="status" data-build="new">
      A new version of maelstrom is available.{' '}
      <AppButton variant="quiet" className={styles.action} onClick={() => window.location.reload()}>
        Reload
      </AppButton>
    </div>
  );
}
