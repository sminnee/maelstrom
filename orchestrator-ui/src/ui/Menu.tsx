import { Icon, type IconName } from './Icon';
import { IconButton } from './IconButton';
import { useAnchorName } from './useAnchorName';
import { usePopoverMenu } from './usePopoverMenu';
import menuStyles from './popoverMenu.module.css';
import styles from './Menu.module.css';

export interface MenuItem {
  label: string;
  icon?: IconName;
  onSelect: () => void;
}

export interface MenuGroup {
  /** The group's heading. A menu of one group may leave it out. */
  heading?: string;
  items: MenuItem[];
}

/**
 * A popover menu of groups, each with a mono heading, behind an icon button:
 * "more" by default. Each item is a `menuitem`; a pick calls its handler and
 * closes the popover.
 */
export function Menu({
  label,
  icon = 'more',
  groups,
}: {
  /** The trigger's name. */
  label: string;
  icon?: IconName;
  groups: MenuGroup[];
}) {
  const menu = usePopoverMenu();
  const { anchorStyle } = useAnchorName();
  return (
    <>
      <IconButton
        {...menu.triggerProps}
        label={label}
        icon={icon}
        className={styles.trigger}
        style={anchorStyle}
      />
      <div {...menu.menuProps} className={menuStyles.menu} style={anchorStyle}>
        {groups.map((group, g) => (
          <div key={group.heading ?? g} role="group" aria-label={group.heading}>
            {group.heading && (
              <div className={menuStyles.group} aria-hidden="true">
                {group.heading}
              </div>
            )}
            {group.items.map((item) => (
              <button
                key={item.label}
                type="button"
                role="menuitem"
                tabIndex={-1}
                className={`${menuStyles.item} ${styles.item}`}
                onClick={() => {
                  menu.close();
                  item.onSelect();
                }}
              >
                {item.icon && <Icon name={item.icon} size={14} />}
                {item.label}
              </button>
            ))}
          </div>
        ))}
      </div>
    </>
  );
}
