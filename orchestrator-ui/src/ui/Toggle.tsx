import { AppButton, type AppButtonProps } from './AppButton';
import styles from './Toggle.module.css';

/**
 * An on-or-off control: a pill with a knob, then its label. A `role="switch"`,
 * named by the label. A click, or Space, calls `onChange` with the new value.
 * It runs on `AppButton`, so a command it sends shows its progress and its
 * failure as a button does.
 */
export function Toggle({
  label,
  on,
  onChange,
  title,
  className,
  ...rest
}: Omit<AppButtonProps, 'onClick' | 'onChange' | 'children' | 'variant' | 'icon' | 'role'> & {
  label: string;
  on: boolean;
  onChange: (next: boolean) => void | Promise<unknown>;
}) {
  return (
    <AppButton
      {...rest}
      variant="quiet"
      role="switch"
      aria-checked={on}
      className={[styles.toggle, className].filter(Boolean).join(' ')}
      title={title ?? label}
      onClick={() => onChange(!on)}
    >
      <span className={styles.track} aria-hidden="true" />
      <span className="truncate">{label}</span>
    </AppButton>
  );
}
