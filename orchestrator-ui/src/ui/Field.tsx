import { useId, type ReactElement } from 'react';
import styles from './Field.module.css';

/**
 * A labelled input: a mono label above the control, tied to it by `for` and
 * `id`. `children` is called with the id to put on the control, so any input,
 * select or `TextArea` can sit here.
 */
export function Field({
  label,
  children,
}: {
  label: string;
  children: (id: string) => ReactElement;
}) {
  const id = useId();
  return (
    <div className={styles.field}>
      <label className={styles.label} htmlFor={id}>
        {label}
      </label>
      {children(id)}
    </div>
  );
}
