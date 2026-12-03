import { useLayoutMode } from '../layout/useLayoutMode';
import { useShowing } from '../layout/useShowing';
import { activeFilterCount } from '../selectors/filterCount';
import { useAppStore } from '../store/store';
import type { Pane, Side, View } from '../store/uiSlice';
import { Link } from 'react-router';
import { useLinkState, useGo, useHrefFor, useLoc } from '../nav/useNav';
import { useNewWork, useWelcome } from '../nav/useOverlays';
import { AgentsChip } from './AgentsChip';
import { GatesChip } from './GatesChip';
import { AttentionChip } from './AttentionChip';
import { FilterBar } from './FilterBar';
import { UsageChips } from './UsageChips';
import { actionIcon } from '../ui/actionIcons';
import { AppButton } from '../ui/AppButton';
import { Mark } from '../ui/Mark';
import styles from './TopBar.module.css';

const PANES: { pane: Pane; label: string }[] = [
  { pane: 'desk', label: 'Desk' },
  { pane: 'list', label: 'Tasks' },
  { pane: 'comms', label: 'Comms' },
  { pane: 'projects', label: 'Projects' },
  { pane: 'foreman', label: 'Chat' },
  { pane: 'tabs', label: 'Tabs' },
];

/**
 * The screen strip of a pushed screen of the narrow layout: Close, what the
 * screen is, where its actions go, and the side sheet's button.
 */
export interface StripState {
  title: string;
  /** Goes to the view under the screens. */
  onClose: () => void;
  sheetOpen: boolean;
  onMore: () => void;
}

/**
 * The top bar. On the narrow layout `strip` replaces it with the screen strip:
 * a pushed screen has one row of chrome.
 */
export function TopBar({
  strip,
  actionsTarget,
  filters,
}: {
  strip?: StripState;
  /** Receives the element the screen's actions portal into. */
  actionsTarget?: (el: HTMLElement | null) => void;
  /** The Filters side sheet of a narrow main view. */
  filters?: { open: boolean; onOpen: () => void };
}) {
  const newWork = useNewWork();
  const mode = useLayoutMode();
  const narrow = mode === 'narrow';
  if (narrow && strip) {
    return (
      <header className={styles.bar} data-narrow data-testid="top-bar">
        <h1 className="srOnly">maelstrom</h1>
        <div className={styles.row}>
          <button
            type="button"
            className={`bareButton ${styles.close}`}
            aria-label="Close"
            onClick={strip.onClose}
          >
            {actionIcon('close')}
          </button>
          <span className={styles.screenTitle} data-testid="screen-title">
            {strip.title}
          </span>
          <span className={styles.actions} ref={actionsTarget} />
          {/* A chip that reads 0 is noise on the screen strip. */}
          <AttentionChip hideWhenClear />
          <button
            type="button"
            className={`bareButton ${styles.more}`}
            aria-label="More"
            aria-haspopup="dialog"
            aria-expanded={strip.sheetOpen}
            onClick={strip.onMore}
          >
            ⋯
          </button>
        </div>
      </header>
    );
  }
  if (narrow) {
    return (
      <header className={styles.bar} data-narrow data-testid="top-bar">
        <div className={styles.row}>
          {/* The narrow type scale leaves no room for the word. A screen reader keeps it. */}
          <Brand word={false} />
          {/* The one reading a phone's bar holds: the Welcome dialog holds the rest. */}
          <AgentsChip />
          <div className={styles.spacer} />
          <AttentionChip />
          {filters && <FiltersButton {...filters} />}
          <AppButton variant="ink" icon={actionIcon('new')} onClick={() => newWork.open()}>
            New
          </AppButton>
        </div>
        <PaneMenu side={null} />
      </header>
    );
  }
  return (
    <header className={styles.bar} data-testid="top-bar">
      <Brand word />
      <PaneMenu side={mode === 'wide' ? 'left' : null} />
      <FilterBar />
      <div className={styles.spacer} />
      <Readings />
      <AttentionChip />
      {/* Over the slot its items show in. */}
      {mode === 'wide' && <PaneMenu side="right" />}
      {/* The one action ends the bar, as it does on the narrow layout. */}
      <AppButton variant="ink" icon={actionIcon('new')} onClick={() => newWork.open()}>
        New
      </AppButton>
    </header>
  );
}

/**
 * The brand, as the button that opens the Welcome dialog. The mark is
 * decoration: the word names the app, shown or for a screen reader only.
 */
function Brand({ word }: { word: boolean }) {
  const welcome = useWelcome();
  return (
    <h1 className={styles.brand}>
      <button
        type="button"
        className={`bareButton ${styles.brandButton}`}
        aria-label="About maelstrom"
        onClick={welcome.open}
      >
        <span className={styles.mark}>
          <Mark size={24} />
        </span>
        {word ? 'maelstrom' : <span className="srOnly">maelstrom</span>}
      </button>
    </h1>
  );
}

/**
 * The readings, as one group. The chips decide what to show, so the bar never
 * has to know what a reading means.
 */
function Readings() {
  return (
    <div className={styles.readings}>
      <UsageChips />
      <AgentsChip />
      <GatesChip />
    </div>
  );
}

/** The narrow layout's way to the filters, with a count of those in force. */
function FiltersButton({ open, onOpen }: { open: boolean; onOpen: () => void }) {
  const { view, filters, listFilters } = useLoc();
  const count = activeFilterCount(view, filters, listFilters);
  return (
    <AppButton
      variant="quiet"
      icon={actionIcon('filter')}
      aria-haspopup="dialog"
      aria-expanded={open}
      onClick={onOpen}
    >
      {count ? `Filters · ${count}` : 'Filters'}
    </AppButton>
  );
}

/**
 * The head of the More side sheet: the agents chip and New, which the screen
 * strip has no room for. New closes the sheet, as anything that navigates does.
 */
export function SheetHead({ onClose }: { onClose: () => void }) {
  const newWork = useNewWork();
  return (
    <>
      <AgentsChip />
      <div className={styles.spacer} />
      <AppButton
        variant="ink"
        icon={actionIcon('new')}
        onClick={() => {
          onClose();
          newWork.open();
        }}
      >
        New
      </AppButton>
    </>
  );
}

/**
 * One group of menu items. The wide layout draws one group for each side, with
 * the items anchored there. The other layouts have one slot, so they pass
 * `null` and get one group.
 */
function PaneMenu({ side }: { side: Side | null }) {
  const mode = useLayoutMode();
  const showing = useShowing();
  const anchors = useAppStore((s) => s.ui.anchors);
  const panes = PANES.filter(({ pane }) =>
    // The narrow layout has no panel.
    side === null ? mode !== 'narrow' || pane !== 'tabs' : anchors[pane] === side,
  );
  // An empty group would draw as a bare border.
  if (panes.length === 0) return null;
  return (
    <div
      className={styles.views}
      role="group"
      aria-label={side === null ? 'Views' : side === 'left' ? 'Left slot' : 'Right slot'}
    >
      {panes.map(({ pane, label }) => {
        const props = {
          label,
          side,
          on: showing.includes(pane),
          title:
            side === null ? undefined : `Shift-click to move ${label} to the ${otherSide(side)}`,
        };
        return pane === 'tabs' ? (
          <TabsItem key={pane} {...props} />
        ) : (
          <ViewItem key={pane} view={pane} {...props} />
        );
      })}
    </div>
  );
}

interface ItemProps {
  label: string;
  side: Side | null;
  /** Whether the item's pane is on screen. */
  on: boolean;
  title: string | undefined;
}

/**
 * A main view's item: a link to the view, so it opens in a new window too. On the wide
 * layout a click on a showing view closes its slot and leaves the location; a shift-click
 * moves the view to the other side and makes it the location's view.
 */
function ViewItem({ view, label, side, on, title }: ItemProps & { view: View }) {
  const narrow = useLayoutMode() === 'narrow';
  const showPane = useAppStore((s) => s.showPane);
  const togglePane = useAppStore((s) => s.togglePane);
  const moveAnchor = useAppStore((s) => s.moveAnchor);
  const go = useGo();
  // Narrow: the card and the panel tab draw over the view, so a switch that kept them
  // would draw the old screen over the new view.
  const to = useHrefFor(narrow ? { view, card: null, panel: null } : { view });
  const linkState = useLinkState();
  return (
    <Link
      to={to}
      state={linkState}
      className={`${styles.view} nowrap`}
      aria-current={on ? 'true' : undefined}
      title={title}
      onClick={(e) => {
        // A shift-click with no side to move to opens a new window, as on any link.
        if (e.metaKey || e.ctrlKey || e.altKey || e.button !== 0) return;
        if (side === null && e.shiftKey) return;
        if (side !== null && e.shiftKey) {
          e.preventDefault();
          moveAnchor(view);
          go({ view });
        } else if (side !== null && on) {
          e.preventDefault();
          togglePane(view);
        } else {
          // The location may name the view already, while another pane is in front.
          showPane(view);
        }
      }}
    >
      {label}
    </Link>
  );
}

/** The panel's item. The panel is not a location: it shows the tab the location names. */
function TabsItem({ label, side, on, title }: ItemProps) {
  const showPane = useAppStore((s) => s.showPane);
  const togglePane = useAppStore((s) => s.togglePane);
  const moveAnchor = useAppStore((s) => s.moveAnchor);
  return (
    <button
      type="button"
      className={`${styles.view} nowrap`}
      aria-pressed={on}
      title={title}
      onClick={(e) => {
        // One slot cannot close, and has no other side to move to.
        if (side === null) showPane('tabs');
        else if (e.shiftKey) moveAnchor('tabs');
        else togglePane('tabs');
      }}
    >
      {label}
    </button>
  );
}

const otherSide = (side: Side): Side => (side === 'left' ? 'right' : 'left');
