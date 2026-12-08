import { useId, useState, type ReactNode } from 'react';
import { AppButton } from './AppButton';
import { Icon, type IconName } from './Icon';
import { IconButton } from './IconButton';
import { Spinner } from './Spinner';
import { useAnchorName } from './useAnchorName';
import { usePopoverMenu } from './usePopoverMenu';
import menuStyles from './popoverMenu.module.css';
import styles from './Menu.module.css';

export interface MenuItem {
  label: string;
  icon?: IconName;
  /**
   * Runs on a pick. A promise keeps the menu open with the item in its
   * processing state until it settles. A rejection shows "Failed" on the item.
   */
  onSelect?: () => void | Promise<unknown>;
  /** A link item: it opens this URL in a new tab, in place of `onSelect`. */
  href?: string;
  /** The item's words while its promise runs. Defaults to the label. */
  processing?: string;
  /** Ask this first, in the menu's place. Only the `confirm` answer runs the item. */
  confirm?: { question: string; confirm: ReactNode };
  disabled?: boolean;
  /** A second line under the item. A disabled item says why here. */
  detail?: ReactNode;
  /** What the item runs, with no second line: its hover words and its description. */
  hint?: string;
  /** An option of the item above it: it has an indent and no icon. */
  sub?: boolean;
  /** The item removes work: its words are Seal text. */
  danger?: boolean;
}

export interface MenuGroup {
  /** The group's heading. A menu of one group may leave it out. */
  heading?: string;
  items: MenuItem[];
  /** In a menu with `columns`, the column of the group. The first column is the default. */
  column?: 2;
}

type Run = { item: MenuItem; failed?: string };

/**
 * A popover menu of groups, each with a mono heading, behind an icon button:
 * "more" by default. Each item is a `menuitem`; a pick calls its handler and
 * closes the popover. An item with a `confirm` asks its question in the
 * menu first. While an item's promise runs, every item is held.
 */
export function Menu({
  label,
  icon = 'more',
  groups,
  triggerClassName,
  text,
  columns = false,
  chevron = true,
}: {
  /** The trigger's name. With `text`, the trigger's words name it instead. */
  label: string;
  icon?: IconName;
  groups: MenuGroup[];
  triggerClassName?: string;
  /** Words for a text trigger, with a down glyph after them, in place of the icon button. */
  text?: ReactNode;
  /** Draw the groups in columns, with a hairline between two groups of a column. */
  columns?: boolean;
  /** Whether a text trigger ends with the down glyph. */
  chevron?: boolean;
}) {
  const menu = usePopoverMenu();
  const { anchorStyle } = useAnchorName();
  const ids = useId();
  const [asking, setAsking] = useState<MenuItem | null>(null);
  // The run of an item, matched by label: a caller may build its items again each render.
  const [run, setRun] = useState<Run | null>(null);
  const busy = run !== null && run.failed === undefined;

  const go = (item: MenuItem) => {
    setAsking(null);
    const result = item.onSelect?.();
    if (!(result instanceof Promise)) {
      menu.close();
      return;
    }
    setRun({ item });
    result.then(
      () => {
        setRun(null);
        menu.close();
      },
      (err: unknown) => setRun({ item, failed: err instanceof Error ? err.message : String(err) }),
    );
  };

  const pick = (item: MenuItem) => {
    if (item.disabled || busy) return;
    if (item.confirm) {
      setAsking(item);
      return;
    }
    go(item);
  };

  const words = (item: MenuItem) => {
    if (run?.item.label !== item.label) return item.label;
    if (run.failed !== undefined) return <span role="alert">Failed</span>;
    return item.processing ?? item.label;
  };

  const onTrigger = () => {
    setAsking(null);
    if (run?.failed !== undefined) setRun(null);
    menu.triggerProps.onClick();
  };

  const drawGroup = (group: MenuGroup, g: number) => (
    <div key={group.heading ?? g} role="group" aria-label={group.heading}>
      {group.heading && (
        <div className={menuStyles.group} aria-hidden="true">
          {group.heading}
        </div>
      )}
      {group.items.map((item, i) => {
        // The detail or the hint describes the item: why it is held, or what it runs.
        const detailId = item.detail || item.hint ? `${ids}-${g}-${i}` : undefined;
        const body = (
          <>
            <span className={styles.label}>
              {item.icon && !item.sub && <Icon name={item.icon} size={14} />}
              {busy && run.item.label === item.label && <Spinner />}
              <span className={styles.words}>{words(item)}</span>
            </span>
            {item.detail ? (
              <span id={detailId} className={styles.detail}>
                {item.detail}
              </span>
            ) : (
              item.hint && (
                <span id={detailId} className="srOnly">
                  {item.hint}
                </span>
              )
            )}
          </>
        );
        const held = item.disabled || (busy && run?.item.label !== item.label);
        return item.href && !item.disabled ? (
          <a
            key={item.label}
            role="menuitem"
            tabIndex={-1}
            aria-describedby={detailId}
            title={item.label}
            className={`${menuStyles.item} ${styles.item}`}
            href={item.href}
            target="_blank"
            rel="noreferrer"
            onClick={() => menu.close()}
          >
            {body}
          </a>
        ) : (
          <button
            key={item.label}
            type="button"
            role="menuitem"
            tabIndex={-1}
            aria-label={item.label}
            aria-describedby={detailId}
            aria-disabled={held || undefined}
            aria-busy={run?.item.label === item.label && busy ? true : undefined}
            // A cut label shows in full on hover; a failed run shows its error instead.
            title={
              (run?.item.label === item.label ? run.failed : undefined) ??
              (item.hint ? `${item.label}: ${item.hint}` : item.label)
            }
            className={`${menuStyles.item} ${styles.item}`}
            data-sub={item.sub || undefined}
            data-danger={item.danger || undefined}
            onClick={() => pick(item)}
          >
            {body}
          </button>
        );
      })}
    </div>
  );
  const column = (which: 1 | 2) =>
    groups.flatMap((group, g) => ((group.column ?? 1) === which ? [drawGroup(group, g)] : []));

  const drawBody = () => {
    if (!columns) return groups.map(drawGroup);
    return (
      <div className={styles.columns}>
        {([1, 2] as const).map((which) => {
          const drawn = column(which);
          return drawn.length > 0 ? (
            <div key={which} className={styles.column}>
              {drawn}
            </div>
          ) : null;
        })}
      </div>
    );
  };

  return (
    <>
      {text === undefined ? (
        <IconButton
          {...menu.triggerProps}
          label={label}
          icon={icon}
          className={`${styles.trigger} ${triggerClassName ?? ''}`}
          style={anchorStyle}
          onClick={(e) => {
            e.stopPropagation();
            onTrigger();
          }}
        />
      ) : (
        <button
          type="button"
          {...menu.triggerProps}
          className={`${styles.trigger} ${styles.textTrigger} ${triggerClassName ?? ''}`}
          style={anchorStyle}
          title={label}
          onClick={(e) => {
            e.stopPropagation();
            onTrigger();
          }}
        >
          {text}
          {chevron && <Icon name="down" size={16} />}
        </button>
      )}
      <div
        {...menu.menuProps}
        className={menuStyles.menu}
        style={anchorStyle}
        onClick={(e) => e.stopPropagation()}
      >
        {asking?.confirm ? (
          <div className={styles.ask} role="alertdialog" aria-label={asking.confirm.question}>
            <span className="wrap">{asking.confirm.question}</span>
            <div className={styles.answers}>
              <AppButton size="small" onClick={() => setAsking(null)}>
                Keep it
              </AppButton>
              <AppButton size="small" variant="ink" onClick={() => go(asking)}>
                {asking.confirm.confirm}
              </AppButton>
            </div>
          </div>
        ) : (
          drawBody()
        )}
      </div>
    </>
  );
}
