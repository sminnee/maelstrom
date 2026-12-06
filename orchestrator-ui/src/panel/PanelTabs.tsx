import { tabAttribution } from '../selectors/tabs';
import { useWorld } from '../api/useWorld';
import { useLayoutMode } from '../layout/useLayoutMode';
import { useBody, useShowView } from '../layout/useBody';
import { useAppStore } from '../store/store';
import type { PanelTab } from '../store/uiSlice';
import { actionIcon } from '../ui/actionIcons';
import { AppButton } from '../ui/AppButton';
import { Icon, type IconName } from '../ui/Icon';
import { IconButton } from '../ui/IconButton';
import { TabChip } from './TabChip';
import { TabPicker } from './TabPicker';
import { usePanelNav } from './usePanelNav';
import type { TabGroup } from '../selectors/tabs';
import styles from './PanelTabs.module.css';

/** The icon of each kind of tab. */
const TAB_ICON: Record<PanelTab['kind'], IconName> = {
  session: 'session',
  document: 'doc',
  changes: 'changes',
  devenv: 'external',
  foreman: 'session',
};

/** A small panel with its right half filled: this tab shows in the body's right half. */
function SplitMark() {
  return (
    <svg
      className={styles.splitMark}
      width="12"
      height="12"
      viewBox="0 0 12 12"
      aria-hidden="true"
      focusable="false"
    >
      <rect x="1" y="1.5" width="10" height="9" rx="1.5" fill="none" stroke="currentColor" />
      <rect x="6" y="1.5" width="5" height="9" fill="currentColor" />
    </svg>
  );
}

export const PANEL_BODY_ID = 'panel-body';
/** What a sidebar row controls: the worktree bar, the strip and the body. */
export const PANEL_GROUP_ID = 'panel-group';

/**
 * The tabs of the worktree in view, then the **Tab picker** and the controls that hide the
 * panel. The sidebar switches between worktrees.
 */
export function PanelTabs({
  group,
  onClose,
}: {
  group: TabGroup | null;
  onClose: (keys: string[]) => void;
}) {
  const { world } = useWorld();
  const tabs = group?.tabs ?? [];
  const { activeTabKey, activate, split: toggleSplit } = usePanelNav();
  const splitKey = useAppStore((s) => (group ? s.ui.splitTabs[group.key] : undefined));
  // Shift puts a tab beside the active one, or takes it back out.
  const choose = (key: string, shift: boolean) => {
    if (shift) toggleSplit(key);
    else activate(key);
  };

  // One tab stop for the strip; arrows move between tabs.
  const onKeyDown = (e: React.KeyboardEvent, index: number) => {
    const key = tabs[index]?.key;
    // A key on the close button is the button's own, not the tab's.
    if (!key || e.target !== e.currentTarget) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      choose(key, e.shiftKey);
    }
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      // The split tab cannot be active, so the arrows pass over it: focus and
      // the strip's one tab stop stay on the same tab.
      const ring = tabs.filter((t, i) => i === index || t.key !== splitKey);
      const at = ring.indexOf(tabs[index]!);
      const next = ring[(at + (e.key === 'ArrowRight' ? 1 : ring.length - 1)) % ring.length];
      if (next) {
        activate(next.key);
        (e.currentTarget.parentElement?.children[tabs.indexOf(next)] as HTMLElement)?.focus();
      }
    }
  };

  return (
    <div className={styles.band}>
      <div className={styles.strip} role="tablist" aria-label="Open tabs">
        {tabs.map((tab, index) => {
          const attribution = tabAttribution(world, tab);
          const active = tab.key === activeTabKey;
          const split = tab.key === splitKey;
          return (
            <div
              key={tab.key}
              role="tab"
              // Both tabs in view are selected: the body shows them side by side.
              aria-selected={active || split}
              aria-controls={PANEL_BODY_ID}
              tabIndex={active ? 0 : -1}
              className={`${styles.tab} nowrap`}
              data-active={active || undefined}
              data-split={split || undefined}
              data-tab-key={tab.key}
              // The name is pinned rather than computed. A tab's contents win
              // over its `title`, and the close button's own label joins them,
              // so the computed name reads "NORT-7 Close NORT-7".
              aria-label={[attribution.id, attribution.label].filter(Boolean).join(' ')}
              // The strip has no room for the task's title, so the tooltip carries it.
              title={attribution.title || undefined}
              onClick={(e) => choose(tab.key, e.shiftKey)}
              onKeyDown={(e) => onKeyDown(e, index)}
            >
              <Icon name={TAB_ICON[tab.kind]} size={14} />
              {attribution.id && <TabChip attribution={attribution} />}
              {split && <SplitMark />}
              {attribution.label && (
                <span className={`${styles.label} truncate`}>{attribution.label}</span>
              )}
              {/* In its own place after the label: the cross never covers it. */}
              <button
                type="button"
                className={styles.close}
                aria-label={['Close', attribution.label, attribution.id].filter(Boolean).join(' ')}
                onClick={(e) => {
                  e.stopPropagation();
                  onClose([tab.key]);
                }}
              >
                {actionIcon('close')}
              </button>
            </div>
          );
        })}
      </div>
      {/* Outside the tablist: the `+` is not a tab, and the arrows pass over it. */}
      {group?.worktree && (
        <span className={styles.picker}>
          <TabPicker worktree={group.worktree} openKeys={tabs.map((t) => t.key)} />
        </span>
      )}
      <span className={styles.spacer} />
      <PanelShowControls />
    </div>
  );
}

/**
 * The end of the strip. The wide layout has Full width and Hide the panel, or "Show the
 * desk" when the panel is at full width: a document or the Changes tab takes it by itself.
 * The medium layout draws the panel over the view, so "Show the desk" is its one control.
 */
function PanelShowControls() {
  const mode = useLayoutMode();
  const body = useBody();
  const setPanel = useAppStore((s) => s.setPanel);
  const showView = useShowView();
  const showDesk = (
    <AppButton
      variant="quiet"
      size="small"
      icon={<Icon name="graph" size={14} />}
      onClick={showView}
    >
      Show the desk
    </AppButton>
  );
  if (mode === 'medium') return <span className={styles.controls}>{showDesk}</span>;
  return (
    <span className={styles.controls}>
      {body.view ? (
        <IconButton label="Full width" icon="fit" onClick={() => setPanel('full')} />
      ) : (
        showDesk
      )}
      <IconButton label="Hide the panel" icon="chevron" onClick={() => setPanel('hidden')} />
    </span>
  );
}
