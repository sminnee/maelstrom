import { useEffect, useState } from 'react';
import { useSecretActions } from '../api/secrets';
import { AppButton } from '../ui/AppButton';
import { CopyButton } from '../ui/CopyButton';
import styles from './Secrets.module.css';

/** How long a revealed value shows. */
export const REVEAL_MS = 30_000;

/**
 * **Reveal**: one Secret's value, after a Passkey prompt for that one Secret. The value stays
 * in this component's state, and hides after {@link REVEAL_MS}.
 */
export function RevealButton({ name, project }: { name: string; project: string | null }) {
  const actions = useSecretActions();
  const [value, setValue] = useState<string | null>(null);
  useEffect(() => {
    if (value === null) return;
    const timer = setTimeout(() => setValue(null), REVEAL_MS);
    return () => clearTimeout(timer);
  }, [value]);
  if (value !== null) {
    return (
      <span className={styles.revealed}>
        <code className={styles.value} data-testid="revealed-value">
          {value}
        </code>
        <CopyButton text={value} />
        <AppButton size="small" variant="quiet" onClick={() => setValue(null)}>
          Hide
        </AppButton>
      </span>
    );
  }
  return (
    <AppButton
      size="small"
      variant="quiet"
      errorChildren={(err) => (err instanceof Error ? err.message : 'Failed')}
      onClick={async () => setValue(await actions.reveal(name, project))}
    >
      Reveal
    </AppButton>
  );
}
