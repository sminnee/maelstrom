import { useEnvWorktree } from '../api/worktrees';
import { useSecretStore } from '../api/secrets';
import type { UnlockDetail, UnlockStart } from '../protocol/attention';
import { UnlockForm } from './UnlockForm';
import styles from './Secrets.module.css';

/** One waiting start in words: "start northwind/alpha", "restart ladle in northwind/alpha". */
function startWords(start: UnlockStart): string {
  const where = `${start.project}/${start.nato}`;
  return `${start.action} ${start.service ? `${start.service} in ${where}` : where}`;
}

/**
 * An **Unlock prompt**: the locked **Secret store**, and each environment start it refused.
 * The unlock clears the prompt, then this card sends each waiting start again. An unlock from
 * the CLI starts nothing.
 */
export function UnlockPrompt({ prompt }: { prompt: UnlockDetail }) {
  const store = useSecretStore();
  const env = useEnvWorktree();
  const { starts } = prompt;
  const startAll = () => {
    for (const s of starts) {
      env.mutate({ worktreeId: s.worktreeId, action: s.action, service: s.service ?? undefined });
    }
  };
  return (
    <div
      role="group"
      className={styles.prompt}
      aria-label="Unlock the Secret store"
      data-testid="unlock-prompt"
    >
      <div className={`eyebrow ${styles.head}`}>Secret store · locked</div>
      {starts.length > 0 && (
        <>
          <p className={styles.note}>These starts wait on the unlock:</p>
          <ul className={styles.starts}>
            {starts.map((s) => (
              <li key={`${s.worktreeId}/${s.action}/${s.service ?? ''}`} className="truncate">
                {startWords(s)}
              </li>
            ))}
          </ul>
        </>
      )}
      {store.data && (
        <UnlockForm
          exists={store.data.exists}
          passkeyUnlock={store.data.passkeyUnlock}
          start={starts.length > 0 ? startAll : undefined}
        />
      )}
    </div>
  );
}
