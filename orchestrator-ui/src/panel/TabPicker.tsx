import { useWorld } from '../api/useWorld';
import type { Worktree } from '../protocol/entities';
import { runningServices } from '../selectors/lozenges';
import { devEnvTab, type TabOf } from '../selectors/tabs';
import { worktreeTabOffers, type Offer } from '../selectors/worktreeTabs';
import { PanelLink } from '../shell/PanelLink';
import { actionIcon } from '../ui/actionIcons';
import { IconButton } from '../ui/IconButton';
import { useAnchorName } from '../ui/useAnchorName';
import { useNow } from '../ui/useNow';
import { usePopoverMenu } from '../ui/usePopoverMenu';
import menuStyles from '../ui/popoverMenu.module.css';
import styles from './TabPicker.module.css';

/** A dev env offer: it carries the URL the narrow layout links out to. */
interface DevEnvOffer {
  tab: TabOf<'devenv'>;
  label: string;
  url: string;
}

/**
 * The **Tab picker**: a `+` at the end of the strip, with a menu of each tab worktree
 * `worktree` can show, in three groups: Documents, Sessions, and Worktree (the changes and
 * the dev env). A choice opens the tab as a panel link does.
 */
export function TabPicker({ worktree, openKeys }: { worktree: Worktree; openKeys: string[] }) {
  const { world } = useWorld();
  const now = useNow();
  const menu = usePopoverMenu();
  const { anchorStyle } = useAnchorName();
  const offers = worktreeTabOffers(world, worktree, now);
  const live = runningServices(worktree).filter((s) => s.url);
  const devEnvs: DevEnvOffer[] = live.map((s) => ({
    tab: devEnvTab(worktree.id, s.name),
    label: live.length > 1 ? `Dev env: ${s.name}` : 'Dev env',
    url: s.url,
  }));
  const worktreeItems: (Offer | DevEnvOffer)[] = [
    ...(offers.changes ? [{ tab: offers.changes, label: 'Changes', prefix: null }] : []),
    ...devEnvs,
  ];

  const item = (offer: Offer | DevEnvOffer) => {
    const open = openKeys.includes(offer.tab.key);
    const target = 'url' in offer ? { tab: offer.tab, external: offer.url } : { tab: offer.tab };
    return (
      <PanelLink
        key={offer.tab.key}
        {...target}
        role="menuitem"
        aria-current={open}
        icon={false}
        className={`${menuStyles.item} ${styles.item}`}
      >
        <span className={styles.mark} aria-hidden="true">
          {open && actionIcon('approve')}
        </span>
        {'prefix' in offer && offer.prefix && <span className={styles.prefix}>{offer.prefix}</span>}
        <span className="truncate">{offer.label}</span>
      </PanelLink>
    );
  };
  const section = (heading: string, items: (Offer | DevEnvOffer)[]) =>
    items.length > 0 && (
      <div role="group" aria-label={heading} className={styles.group}>
        <span className={menuStyles.group} aria-hidden="true">
          {heading}
        </span>
        {items.map(item)}
      </div>
    );

  return (
    <>
      <IconButton
        {...menu.triggerProps}
        label="Open a tab"
        icon="plus"
        className={styles.trigger}
        style={anchorStyle}
      />
      {/* A pick closes the menu before the link opens its tab. A click on a
          heading is not a pick. */}
      <div
        {...menu.menuProps}
        className={`${menuStyles.menu} ${styles.menu}`}
        style={anchorStyle}
        onClickCapture={(e) => {
          if ((e.target as Element).closest('[role="menuitem"]')) menu.close();
        }}
      >
        {section('Documents', offers.documents)}
        {section('Sessions', offers.sessions)}
        {section('Worktree', worktreeItems)}
      </div>
    </>
  );
}
