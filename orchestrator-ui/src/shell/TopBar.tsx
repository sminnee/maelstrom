import type { MouseEvent } from 'react';
import { Link, useHref, useLinkClickHandler } from 'react-router';
import { useLayoutMode } from '../layout/useLayoutMode';
import { useBody, useShowView } from '../layout/useBody';
import { activeFilterCount } from '../selectors/filterCount';
import { foremanTab } from '../selectors/tabs';
import { useAppStore } from '../store/store';
import type { View } from '../store/uiSlice';
import type { LocPatch } from '../nav/location';
import { useLinkState, useHrefFor, useLoc } from '../nav/useNav';
import { useNewWork, useWelcome } from '../nav/useOverlays';
import { AttentionChip } from './AttentionChip';
import { UsageReading } from './UsageReading';
import { actionIcon } from '../ui/actionIcons';
import { AppButton } from '../ui/AppButton';
import { Mark } from '../ui/Mark';
import { PaneLink, PaneLinks } from '../ui/PaneLink';
import styles from './TopBar.module.css';

/** A pane link of the top bar: a main view, or Chat, which opens the **Foreman tab**. */
type Pane = View | 'chat';

const PANES: { pane: Pane; label: string }[] = [
  { pane: 'desk', label: 'Desk' },
  { pane: 'list', label: 'Tasks' },
  { pane: 'comms', label: 'Comms' },
  { pane: 'projects', label: 'Projects' },
  { pane: 'chat', label: 'Chat' },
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
          <AttentionChip />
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
          {/* The one reading: its popout holds the rest. */}
          <UsageReading />
          <div className={styles.spacer} />
          <AttentionChip />
          {filters && <FiltersButton {...filters} />}
          <AppButton variant="ink" icon={actionIcon('new')} onClick={() => newWork.open()}>
            New
          </AppButton>
        </div>
        <NarrowPaneMenu />
      </header>
    );
  }
  return (
    <header className={styles.bar} data-testid="top-bar">
      <Brand word />
      <PaneLinks label="Views">
        {PANES.map(({ pane, label }) => (
          <TopPaneLink key={pane} pane={pane} label={label} />
        ))}
      </PaneLinks>
      <div className={styles.spacer} />
      <UsageReading />
      <AttentionChip />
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
          <Mark size={25} />
        </span>
        {word ? 'maelstrom' : <span className="srOnly">maelstrom</span>}
      </button>
    </h1>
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
 * The head of the More side sheet: the usage reading and New, which the screen
 * strip has no room for. New closes the sheet, as anything that navigates does.
 */
export function SheetHead({ onClose }: { onClose: () => void }) {
  const newWork = useNewWork();
  return (
    <>
      <UsageReading />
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

/** Where a pane link goes: its view, or the **Foreman tab** over the current view. */
const patchOf = (pane: Pane): LocPatch =>
  pane === 'chat' ? { panel: foremanTab, projectDetail: null } : { view: pane };

/** Whether a pane is in front: its view on screen, or the Foreman tab open in the panel. */
function usePaneOn(pane: Pane): boolean {
  const { view, panel } = useLoc();
  const body = useBody();
  if (pane === 'chat') return body.panel && panel?.kind === 'foreman';
  return body.view && view === pane;
}

/**
 * A pane link of the wide and the medium layout. A view's link brings the view in front of a
 * panel that covers it. Chat opens the Foreman tab and shows the panel, as a panel link does.
 */
function TopPaneLink({ pane, label }: { pane: Pane; label: string }) {
  const on = usePaneOn(pane);
  const to = useHrefFor(patchOf(pane));
  const href = useHref(to);
  const state = useLinkState();
  const navigate = useLinkClickHandler<HTMLAnchorElement>(to, { state });
  const showView = useShowView();
  const openTab = useAppStore((s) => s.openTab);
  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    navigate(e);
    // A click the browser keeps, such as one that opens a new window, changes nothing here.
    if (!e.defaultPrevented) return;
    // The location may name the view or the tab already.
    if (pane === 'chat') openTab(foremanTab);
    else showView();
  };
  return (
    <PaneLink href={href} on={on} onClick={onClick}>
      {label}
    </PaneLink>
  );
}

/**
 * The narrow layout's menu: one segment per pane. Narrow: the card and the panel tab draw
 * over the view, so a move to a view leaves them, and Chat opens the Foreman tab as a screen.
 */
function NarrowPaneMenu() {
  const { view, panel } = useLoc();
  const linkState = useLinkState();
  const chat = panel?.kind === 'foreman';
  return (
    <div className={styles.views} role="group" aria-label="Views">
      {PANES.map(({ pane, label }) => (
        <NarrowItem
          key={pane}
          label={label}
          patch={pane === 'chat' ? { panel: foremanTab } : { view: pane, card: null, panel: null }}
          on={pane === 'chat' ? chat : !chat && view === pane}
          state={linkState}
        />
      ))}
    </div>
  );
}

function NarrowItem({
  label,
  patch,
  on,
  state,
}: {
  label: string;
  patch: LocPatch;
  on: boolean;
  state: unknown;
}) {
  const to = useHrefFor(patch);
  return (
    <Link
      to={to}
      state={state}
      className={`${styles.view} nowrap`}
      aria-current={on ? 'true' : undefined}
    >
      {label}
    </Link>
  );
}
