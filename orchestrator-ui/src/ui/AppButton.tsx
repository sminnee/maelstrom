import type { ReactNode } from 'react';
import { Spinner } from './Spinner';
import { useClickLifecycle } from './useClickLifecycle';
import styles from './AppButton.module.css';

export type ButtonClickHandler = (
  e: React.MouseEvent<HTMLButtonElement>,
) => void | Promise<unknown>;

export interface AppButtonProps extends Omit<
  React.ButtonHTMLAttributes<HTMLButtonElement>,
  'onClick'
> {
  ref?: React.Ref<HTMLButtonElement>;
  onClick?: ButtonClickHandler;
  /**
   * `primary` is the Seal button: only the action that answers an attention
   * item takes it, at most one in a view. `ink` is the main action of a view
   * with no attention item. `ghost` is an Ink outline. `danger` is a Seal
   * outline. `quiet` is an icon and a word in Slate.
   */
  variant?: 'primary' | 'ink' | 'ghost' | 'danger' | 'quiet';
  /** `small` is 28 px high; the default is the control height, 32 px. */
  size?: 'default' | 'small';
  /**
   * Drawn before the text — one of `actionIcons.ts`. Decorative; the text
   * stays the name. On the narrow layout the text is a caption under it, unless `inline`.
   */
  icon?: ReactNode;
  /** Keeps the icon beside the text on the narrow layout: a tools row or a status row has room. */
  inline?: boolean;
  /** Shown beside the spinner while the handler is pending. Defaults to `children`. */
  processingChildren?: ReactNode;
  /** Shown after the handler rejects. Defaults to "Failed"; the message goes in `title`. */
  errorChildren?: ReactNode | ((err: unknown) => ReactNode);
  /** Passed to `useClickLifecycle`. */
  errorResetMs?: number;
  onError?: (err: unknown) => void;
}

/**
 * A button that owns the life of its click — see `useClickLifecycle`, and
 * `docs/dev/orchestrator-ui.md`, "Commands are mutations".
 *
 * The click never reaches the element behind the button, so a button on a
 * canvas node does not also toggle the node.
 */
export function AppButton({
  onClick,
  variant = 'ghost',
  size = 'default',
  icon,
  processingChildren,
  errorChildren = 'Failed',
  errorResetMs = 3000,
  onError,
  children,
  className,
  disabled,
  title,
  type = 'button',
  inline,
  ...rest
}: AppButtonProps) {
  const { state, run } = useClickLifecycle({ errorResetMs, onError });

  const handleClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (!onClick) return;
    void run(() => onClick(e));
  };

  // A label that wraps makes a pill a blob: the row wraps, not the label.
  const label = (content: ReactNode) =>
    textOf(content) !== undefined ? <span className="truncate">{content}</span> : content;
  const classes = [styles.button, 'nowrap', className].filter(Boolean).join(' ');
  return (
    <button
      {...rest}
      type={type}
      className={classes}
      disabled={disabled || state.kind === 'processing'}
      aria-busy={state.kind === 'processing' || undefined}
      data-state={state.kind}
      data-variant={variant}
      data-size={size}
      data-icon={icon === undefined ? undefined : ''}
      data-inline={inline ? '' : undefined}
      title={state.kind === 'error' ? state.message : (title ?? textOf(children))}
      onClick={handleClick}
    >
      {state.kind === 'processing' ? (
        <>
          <Spinner />
          {label(processingChildren ?? children)}
        </>
      ) : state.kind === 'error' ? (
        <span role="alert" className="truncate">
          {typeof errorChildren === 'function' ? errorChildren(state.error) : errorChildren}
        </span>
      ) : (
        <>
          {icon}
          {label(children)}
        </>
      )}
    </button>
  );
}

/** The label as text, when it is only text: a pill cuts it, and `title` holds it whole. */
function textOf(children: ReactNode): string | undefined {
  const parts = Array.isArray(children) ? children : [children];
  if (!parts.every((p) => typeof p === 'string' || typeof p === 'number')) return undefined;
  const text = parts.join('');
  return text === '' ? undefined : text;
}
