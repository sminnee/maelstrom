import { useCallback, useState, type ReactNode } from 'react';
import { AppButton, type AppButtonProps } from './AppButton';
import { actionIcon } from './actionIcons';
import { Spinner } from './Spinner';
import { useAnchorName } from './useAnchorName';
import { useClickLifecycle } from './useClickLifecycle';
import { usePopoverMenu } from './usePopoverMenu';
import buttonStyles from './AppButton.module.css';
import confirmStyles from './ConfirmButton.module.css';
import menuStyles from './popoverMenu.module.css';
import styles from './SplitButton.module.css';

export interface SplitOption {
  /** The item's whole text. */
  label: string;
  /** The main segment runs this option. With none marked, the first option is the default. */
  isDefault?: boolean;
  /** The main segment's text when this option is the default. Defaults to `label`. */
  buttonLabel?: string;
  /** Drawn before the label, on the main segment and the item. Decorative. */
  icon?: ReactNode;
  /** Shown on the main segment while this option runs. Defaults to `label`. */
  processing?: ReactNode;
  /** A second line under the item. A disabled item says why here. */
  detail?: ReactNode;
  disabled?: boolean;
  /** Ask this first, beside the control. Only the `confirm` answer runs the option. */
  confirm?: { question: string; confirm: ReactNode };
  run: () => Promise<unknown>;
}

/**
 * A button with a menu of longer ways to do the same thing.
 *
 * A click on the main segment runs the default option: the one marked
 * `isDefault`, else `options[0]`. The segment shows its `buttonLabel`, so a
 * long chain can sit behind a short word. The chevron opens a menu of every
 * option in the given order, the default included, so the menu reads as the
 * full list. The default's item is bold, so the menu says what the button
 * does. One option draws a plain button with no chevron.
 *
 * The whole control has one click lifecycle, as `AppButton` does: whichever
 * option runs, its progress and its failure show on the main segment. No click
 * reaches the element behind the control.
 *
 * The menu is a `popover="auto"`, so a click outside or Escape closes it. It is
 * anchored as every popover here is — see `anchoredPopover.module.css`.
 *
 * An option with a `confirm` opens a question in the menu's place, drawn as
 * `ConfirmButton` draws its own. Its answer runs the option through the same
 * lifecycle, so the progress still shows on the main segment. Both segments
 * are held while the question is open, so no second option can start under it.
 */
export function SplitButton({
  options,
  menuLabel = 'More actions',
  variant = 'ghost',
  disabled = false,
  errorResetMs,
  onError,
}: {
  options: SplitOption[];
  /** The chevron's accessible name. A row with two split buttons gives each its own. */
  menuLabel?: string;
  /** Disables both segments, such as while a form is incomplete. */
  disabled?: boolean;
} & Pick<AppButtonProps, 'variant' | 'errorResetMs' | 'onError'>) {
  const { state, run } = useClickLifecycle({ errorResetMs, onError });
  const [running, setRunning] = useState<SplitOption | null>(null);
  const [asking, setAsking] = useState<SplitOption | null>(null);
  const { anchorStyle } = useAnchorName();
  const menu = usePopoverMenu();
  const main = options.find((o) => o.isDefault) ?? options[0]!;
  const processing = state.kind === 'processing';
  const split = options.length > 1;

  const choose = (option: SplitOption) => {
    if (option.confirm) {
      setAsking(option);
      return;
    }
    go(option);
  };

  const go = (option: SplitOption) => {
    setAsking(null);
    setRunning(option);
    void run(option.run);
  };

  // As in `ConfirmButton`: the node exists only while asking, so it is always
  // freshly mounted here and never already open.
  const showAsk = useCallback((el: HTMLDivElement | null) => {
    el?.showPopover();
  }, []);

  const shown = running?.processing ?? running?.label;
  const segment = [buttonStyles.button, 'nowrap'].join(' ');

  return (
    <span
      className={styles.wrap}
      data-split={split || undefined}
      onClick={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        className={`${segment} ${styles.main}`}
        style={split ? undefined : anchorStyle}
        disabled={disabled || main.disabled || processing || asking !== null}
        aria-busy={processing || undefined}
        data-state={state.kind}
        data-variant={variant}
        data-icon={main.icon === undefined ? undefined : ''}
        title={state.kind === 'error' ? state.message : undefined}
        onClick={() => choose(main)}
      >
        {processing ? (
          <>
            <Spinner />
            {shown}
          </>
        ) : state.kind === 'error' ? (
          <span role="alert">Failed</span>
        ) : (
          <>
            {main.icon}
            {main.buttonLabel ?? main.label}
          </>
        )}
      </button>
      {split && (
        <>
          <button
            {...menu.triggerProps}
            type="button"
            className={`${segment} ${styles.chevron}`}
            data-variant={variant}
            style={anchorStyle}
            aria-label={menuLabel}
            disabled={disabled || processing || asking !== null}
          >
            {actionIcon('disclose')}
          </button>
          <div {...menu.menuProps} className={menuStyles.menu} style={anchorStyle}>
            {options.map((option, i) => {
              const detailId = `${menu.menuId}-${i}`;
              return (
                <button
                  key={option.label}
                  type="button"
                  role="menuitem"
                  className={styles.item}
                  data-default={option === main || undefined}
                  aria-label={option.label}
                  aria-describedby={option.detail ? detailId : undefined}
                  aria-disabled={option.disabled || undefined}
                  tabIndex={-1}
                  onClick={() => {
                    if (option.disabled) return;
                    menu.close();
                    choose(option);
                  }}
                >
                  <span className={styles.label}>
                    {option.icon}
                    {option.label}
                  </span>
                  {option.detail && (
                    <span id={detailId} className={styles.detail}>
                      {option.detail}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </>
      )}
      {asking?.confirm && (
        <div
          ref={showAsk}
          className={`${confirmStyles.ask} nowrap`}
          style={anchorStyle}
          role="alertdialog"
          aria-label={asking.confirm.question}
          popover="manual"
        >
          <span>{asking.confirm.question}</span>
          <AppButton onClick={() => setAsking(null)}>Keep it</AppButton>
          <button
            type="button"
            className={buttonStyles.button}
            data-variant="ink"
            onClick={() => go(asking)}
          >
            {asking.confirm.confirm}
          </button>
        </div>
      )}
    </span>
  );
}
