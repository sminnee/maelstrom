import { Icon, type IconName } from './Icon';
import { Spinner } from './Spinner';
import type { ButtonClickHandler } from './AppButton';
import { useClickLifecycle } from './useClickLifecycle';
import styles from './IconButton.module.css';

/**
 * A round button with one icon. The label names it and is its title; the icon
 * is hidden from the accessibility tree. 28 px and Slate; `large` is 32 px
 * with an Ink outline. A handler that returns a promise shows the spinner
 * while it runs, and its failure in the title, as `AppButton` does.
 */
export function IconButton({
  label,
  icon,
  onClick,
  size = 'default',
  className,
  disabled,
  ...rest
}: Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'onClick' | 'title' | 'children'> & {
  label: string;
  icon: IconName;
  onClick?: ButtonClickHandler;
  size?: 'default' | 'large';
  ref?: React.Ref<HTMLButtonElement>;
}) {
  const { state, run } = useClickLifecycle();
  return (
    <button
      type="button"
      {...rest}
      className={[styles.button, className].filter(Boolean).join(' ')}
      aria-label={label}
      title={state.kind === 'error' ? `${label}: ${state.message}` : label}
      disabled={disabled || state.kind === 'processing'}
      aria-busy={state.kind === 'processing' || undefined}
      data-size={size}
      data-state={state.kind}
      onClick={(e) => {
        e.stopPropagation();
        if (onClick) void run(() => onClick(e));
      }}
    >
      {state.kind === 'processing' ? <Spinner /> : <Icon name={icon} />}
    </button>
  );
}
