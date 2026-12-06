import { useLayoutMode } from '../layout/useLayoutMode';
import type { Worktree } from '../protocol/entities';
import { devEnvTab } from '../selectors/tabs';
import { useOpenPanelTab } from '../shell/useOpenPanelTab';
import type { MenuItem } from '../ui/Menu';

/**
 * "Open the dev env" for each running service of `worktree`, as menu items. Wide, an item
 * opens the dev env tab, as a panel link does. Narrow, it links out of the app, as a phone
 * has no room to frame an app.
 */
export function useDevEnvItems(worktree: Worktree | undefined): MenuItem[] {
  const openTab = useOpenPanelTab();
  const narrow = useLayoutMode() === 'narrow';
  const live = (worktree?.env?.services ?? []).filter((s) => s.running && s.url);
  if (!worktree) return [];
  return live.map((s) => {
    const label = live.length > 1 ? `Open the dev env: ${s.name}` : 'Open the dev env';
    if (narrow) return { label, href: s.url };
    const tab = devEnvTab(worktree.id, s.name);
    return {
      label,
      onSelect: () => openTab(tab),
    };
  });
}
