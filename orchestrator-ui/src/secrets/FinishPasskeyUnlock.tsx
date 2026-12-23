import { useState } from 'react';
import { useSecretActions, useSecretStore } from '../api/secrets';
import { AppButton } from '../ui/AppButton';
import styles from './Secrets.module.css';

/**
 * The card that finishes this browser's **Secret grant**. The touch waits for the button:
 * Safari opens a Passkey prompt only on a user gesture.
 */
export function FinishPasskeyUnlock() {
  const store = useSecretStore();
  const actions = useSecretActions();
  const [error, setError] = useState<string | null>(null);
  if (store.data?.thisPasskey !== 'granted') return null;

  const finish = async () => {
    setError(null);
    try {
      await actions.finishPasskeyGrant();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <section
      className={styles.finish}
      aria-label="Finish Secret grant"
      data-testid="finish-passkey-unlock"
    >
      <div className={`eyebrow ${styles.head}`}>Secret store · passkey</div>
      <p className={styles.note}>Touch your passkey to let it unlock the Secret store.</p>
      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
      <div className={styles.acts}>
        <AppButton variant="ink" onClick={finish}>
          Touch passkey
        </AppButton>
      </div>
    </section>
  );
}
