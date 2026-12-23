import { useMemo, useState } from 'react';
import { useSecretActions, useSecretList, useSecretStore, type SecretRow } from '../api/secrets';
import { useWorld } from '../api/useWorld';
import type { ProjectId } from '../protocol/ids';
import { projectMissingSecrets } from '../selectors/secrets';
import { actionIcon } from '../ui/actionIcons';
import { AppButton } from '../ui/AppButton';
import { ConfirmButton } from '../ui/ConfirmButton';
import { Field } from '../ui/Field';
import { RevealButton } from './RevealButton';
import { UnlockForm } from './UnlockForm';
import styles from './Secrets.module.css';

/** The scope a set writes to: the project's, or the global one. */
type Scope = 'project' | 'global';

/**
 * The Project dialog's Secrets tab: the project's and the global Secrets, and the Missing
 * secrets of its worktrees. It sets, replaces, removes after a confirm, and reveals. A locked
 * store shows the unlock first. The values typed here stay in this component's state.
 */
export function SecretsTab({ project }: { project: ProjectId }) {
  const store = useSecretStore();
  const list = useSecretList();
  const { world } = useWorld();
  const rows = useMemo(() => list.data?.secrets ?? [], [list.data]);
  const missing = useMemo(
    () => projectMissingSecrets(Object.values(world.worktrees), project, rows),
    [world.worktrees, project, rows],
  );
  const [editing, setEditing] = useState<{ name: string; scope: Scope } | null>(null);
  const [asking, setAsking] = useState<string | null>(null);

  if (!store.data || !list.data) return <p className={styles.note}>Loading…</p>;
  const locked = store.data.locked;
  const scoped = (r: SecretRow) => r.project === project || r.project === null;
  return (
    <div className={styles.tab} data-testid="secrets-tab">
      {locked && (
        <section className={styles.prompt} aria-label="Unlock the Secret store">
          <div className={`eyebrow ${styles.head}`}>Secret store · locked</div>
          <UnlockForm exists={store.data.exists} passkeyUnlock={store.data.passkeyUnlock} />
        </section>
      )}
      {missing.length > 0 && (
        <p className={styles.missing} data-testid="project-missing-secrets">
          <span>Missing secrets: </span>
          <span className={styles.names}>{missing.join(', ')}</span>{' '}
          {!locked && (
            <button
              type="button"
              className={`bareButton ${styles.linkButton}`}
              onClick={() => setEditing({ name: missing[0]!, scope: 'project' })}
            >
              Set {missing[0]}
            </button>
          )}
        </p>
      )}
      <table className={styles.table}>
        <thead className={styles.columns}>
          <tr>
            <th>Name</th>
            <th>Scope</th>
            <th>Set</th>
            <th aria-label="Actions" />
          </tr>
        </thead>
        <tbody>
          {rows.filter(scoped).map((r) => {
            const key = `${r.project ?? ''}/${r.name}`;
            return (
              <tr key={key} data-testid="secret-row">
                <td className={styles.mono}>{r.name}</td>
                <td>{r.project ?? 'global'}</td>
                <td className={`${styles.faint} ${styles.setAt}`}>{r.setAt.slice(0, 10)}</td>
                <td className={styles.rowActs}>
                  {!locked && (
                    <>
                      <RevealButton name={r.name} project={r.project} />
                      <AppButton
                        size="small"
                        variant="quiet"
                        onClick={() =>
                          setEditing({ name: r.name, scope: r.project ? 'project' : 'global' })
                        }
                      >
                        Replace
                      </AppButton>
                      <RemoveButton
                        row={r}
                        asking={asking === key}
                        onAsk={() => setAsking(key)}
                        onDismiss={() => setAsking(null)}
                      />
                    </>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {!locked &&
        (editing ? (
          <SetForm
            key={`${editing.scope}/${editing.name}`}
            project={project}
            name={editing.name}
            scope={editing.scope}
            done={() => setEditing(null)}
          />
        ) : (
          <div className={styles.acts}>
            <AppButton
              variant="ink"
              icon={actionIcon('new')}
              onClick={() => setEditing({ name: '', scope: 'project' })}
            >
              Add secret
            </AppButton>
          </div>
        ))}
    </div>
  );
}

function RemoveButton({
  row,
  asking,
  onAsk,
  onDismiss,
}: {
  row: SecretRow;
  asking: boolean;
  onAsk: () => void;
  onDismiss: () => void;
}) {
  const actions = useSecretActions();
  return (
    <ConfirmButton
      size="small"
      variant="quiet"
      question={`Remove ${row.name} from ${row.project ?? 'the global scope'}?`}
      confirm="Remove it"
      asking={asking}
      onAsk={onAsk}
      onDismiss={onDismiss}
      onConfirm={() => actions.remove(row.name, row.project).then(onDismiss)}
    >
      Remove
    </ConfirmButton>
  );
}

/** Set or replace one Secret. The value field is masked and never remembered. */
function SetForm({
  project,
  name: initialName,
  scope: initialScope,
  done,
}: {
  project: ProjectId;
  name: string;
  scope: Scope;
  done: () => void;
}) {
  const actions = useSecretActions();
  const [name, setName] = useState(initialName);
  const [value, setValue] = useState('');
  const [scope, setScope] = useState<Scope>(initialScope);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    setError(null);
    try {
      await actions.set(name.trim(), value, scope === 'project' ? project : null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return;
    }
    setValue('');
    done();
  };
  return (
    <form
      className={styles.form}
      aria-label="Set a secret"
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim() && value) void save();
      }}
    >
      <Field label="Name">
        {(id) => (
          <input
            id={id}
            value={name}
            spellCheck={false}
            autoComplete="off"
            className={styles.mono}
            onChange={(e) => setName(e.target.value)}
          />
        )}
      </Field>
      <Field label="Value">
        {(id) => (
          <input
            id={id}
            type="password"
            autoComplete="off"
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
        )}
      </Field>
      <Field label="Scope">
        {(id) => (
          <select id={id} value={scope} onChange={(e) => setScope(e.target.value as Scope)}>
            <option value="project">{project}</option>
            <option value="global">global</option>
          </select>
        )}
      </Field>
      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
      <div className={styles.acts}>
        <AppButton variant="ghost" onClick={done}>
          Cancel
        </AppButton>
        <AppButton type="submit" variant="ink" disabled={!name.trim() || !value}>
          Save
        </AppButton>
      </div>
    </form>
  );
}
