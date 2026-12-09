import type { ReactNode } from 'react';
import type { ChipTone } from '../protocol/chipTone';
import { Icon, type IconName } from './Icon';
import { useAnchorName } from './useAnchorName';
import { usePopoverMenu } from './usePopoverMenu';
import menuStyles from './popoverMenu.module.css';
import styles from './Reading.module.css';

/** One line of a reading's popout: what it measures, and its value. */
export interface ReadingLine {
  label: string;
  value: ReactNode;
  /** The whole sentence, as the hover text. */
  title?: string;
  tone?: ChipTone;
  /** The value is about a window that has ended, so it goes quiet. */
  stale?: boolean;
  /** The line opens what is behind it, such as a chart. The line is then a menu item. */
  onSelect?: () => void;
}

/** A group of lines under a mono heading. */
export interface ReadingGroup {
  heading: string;
  lines: ReadingLine[];
}

/** An item at the foot of the popout, such as a link that opens a dialog. */
export interface ReadingAction {
  label: string;
  onSelect: () => void;
}

/**
 * A reading in a bar: an icon and one value, such as the usage of the week. A click opens a
 * popout with the readings behind it, in groups, and the actions at its foot. The value takes
 * the tone it deserves; a stale value is quiet.
 */
export function Reading({
  label,
  icon,
  value,
  tone = 'neutral',
  stale = false,
  groups,
  actions = [],
}: {
  /** The trigger's name: the reading in words. */
  label: string;
  icon: IconName;
  value: ReactNode;
  tone?: ChipTone;
  stale?: boolean;
  groups: ReadingGroup[];
  actions?: ReadingAction[];
}) {
  const menu = usePopoverMenu();
  const { anchorStyle } = useAnchorName();
  return (
    <>
      <button
        {...menu.triggerProps}
        type="button"
        className={`bareButton ${styles.trigger}`}
        style={anchorStyle}
        aria-label={label}
        title={label}
      >
        <Icon name={icon} />
        <span className={styles.value} data-tone={stale ? 'quiet' : tone} aria-hidden="true">
          {value}
        </span>
      </button>
      <div
        {...menu.menuProps}
        className={`${menuStyles.menu} ${styles.popout}`}
        style={anchorStyle}
      >
        {groups.map((group) => (
          <div key={group.heading} role="group" aria-label={group.heading}>
            <div className={menuStyles.group} aria-hidden="true">
              {group.heading}
            </div>
            {group.lines.map((line) => {
              const body = (
                <>
                  <span>{line.label}</span>
                  <span
                    className={styles.value}
                    data-tone={line.stale ? 'quiet' : (line.tone ?? 'neutral')}
                  >
                    {line.value}
                  </span>
                </>
              );
              const { onSelect } = line;
              return onSelect ? (
                <button
                  key={line.label}
                  type="button"
                  role="menuitem"
                  tabIndex={-1}
                  className={`${menuStyles.item} ${styles.line}`}
                  title={line.title}
                  data-testid="reading-line"
                  onClick={() => {
                    menu.close();
                    onSelect();
                  }}
                >
                  {body}
                </button>
              ) : (
                <div
                  key={line.label}
                  className={styles.line}
                  role="none"
                  title={line.title}
                  data-testid="reading-line"
                >
                  {body}
                </div>
              );
            })}
          </div>
        ))}
        {actions.length > 0 && (
          <div className={styles.actions} role="group">
            {actions.map((action) => (
              <button
                key={action.label}
                type="button"
                role="menuitem"
                tabIndex={-1}
                className={`${menuStyles.item} ${styles.action}`}
                onClick={() => {
                  menu.close();
                  action.onSelect();
                }}
              >
                {action.label}
              </button>
            ))}
          </div>
        )}
      </div>
    </>
  );
}
