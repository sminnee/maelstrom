import { useState } from 'react';
import { useSecretActions } from '../api/secrets';
import { actionIcon } from '../ui/actionIcons';
import { AppButton } from '../ui/AppButton';
import { Field } from '../ui/Field';
import styles from './Secrets.module.css';

/**
 * The passphrase of the **Secret store**. With no store yet it creates one, and asks for the
 * passphrase twice. The passphrase stays in this component's state: no cache, URL or store
 * holds it. `start` sends the Unlock prompt's waiting starts after the unlock: the button then
 * says "Unlock and start". With `passkeyUnlock`, a passkey that can unlock the store does it in
 * one touch, and the passphrase field stays.
 */
export function UnlockForm({
  exists,
  passkeyUnlock = false,
  start,
}: {
  exists: boolean;
  passkeyUnlock?: boolean;
  start?: () => void;
}) {
  const actions = useSecretActions();
  const [passphrase, setPassphrase] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState<string | null>(null);
  const differ = !exists && again !== '' && again !== passphrase;
  const ready = passphrase !== '' && (exists || again === passphrase);

  const run = async () => {
    setError(null);
    try {
      await actions.unlock(passphrase, !exists);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return;
    }
    setPassphrase('');
    setAgain('');
    start?.();
  };

  const runPasskey = async () => {
    setError(null);
    try {
      await actions.unlockWithPasskey();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return;
    }
    start?.();
  };

  return (
    <form
      className={styles.form}
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) void run();
      }}
    >
      {!exists && (
        <p className={styles.note}>There is no Secret store yet. Choose its passphrase.</p>
      )}
      <Field label="Passphrase">
        {(id) => (
          <input
            id={id}
            type="password"
            autoComplete="off"
            value={passphrase}
            onChange={(e) => setPassphrase(e.target.value)}
          />
        )}
      </Field>
      {!exists && (
        <Field label="Passphrase again">
          {(id) => (
            <input
              id={id}
              type="password"
              autoComplete="off"
              value={again}
              aria-invalid={differ || undefined}
              onChange={(e) => setAgain(e.target.value)}
            />
          )}
        </Field>
      )}
      {differ && (
        <p className={styles.error} role="alert">
          The two passphrases differ.
        </p>
      )}
      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
      <div className={styles.acts}>
        {exists && passkeyUnlock && (
          <AppButton onClick={runPasskey}>
            Unlock with passkey
            {start && ' and start'}
          </AppButton>
        )}
        <AppButton type="submit" variant="ink" icon={actionIcon('start')} disabled={!ready}>
          {exists ? 'Unlock' : 'Create'}
          {start && ' and start'}
        </AppButton>
      </div>
    </form>
  );
}
