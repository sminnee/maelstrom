import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import type { ConnectionState } from '../live/changeStream';
import type { TranscriptState } from '../live/transcriptReducer';
import type { AgentId, OperationId } from '../protocol/ids';
import type { NewWorkSeed, PanelShow, PanelTab, UiState } from './uiSlice';
import { initialUiState } from './uiSlice';
import {
  closeTabs as closeTabsIn,
  openTab as openTabIn,
  toggleSplit as toggleSplitIn,
  type TabState,
} from '../selectors/tabs';

export interface AppStore {
  ui: UiState;
  /** What the change stream is doing. */
  connection: ConnectionState;
  /** The transcripts some view is showing, kept live by their streams. */
  transcripts: Record<AgentId, TranscriptState>;
  setConnection(state: ConnectionState): void;
  setTranscript(agentId: AgentId, state: TranscriptState): void;
  dropTranscript(agentId: AgentId): void;
  reset(): void;
  /** How the body draws the panel. See `layout/useBody.ts`. */
  setPanel(panel: PanelShow): void;
  /**
   * Open a tab, or touch it as the active one, and show the panel. A split tab opened again
   * leaves the split and fills the body. The location names the active tab; this keeps the
   * open set in step with it.
   */
  openTab(tab: PanelTab): void;
  /**
   * Show a tab in the right half of its group's body, or take it out. `groupOf` as for
   * `closeTabs`. Returns the tab that is active after, which the caller moves the location to.
   */
  toggleSplit(
    key: string,
    groupOf: (tab: PanelTab) => string,
    active: string | null,
  ): string | null;
  /**
   * Close tabs. `groupOf` names each tab's worktree group, which the store
   * cannot work out: the world lives in the query cache, not here. Returns the tab that is
   * active after, as `toggleSplit` does.
   */
  closeTabs(
    keys: string[],
    groupOf: (tab: PanelTab) => string,
    active: string | null,
  ): string | null;
  /** What the new-work form opens on, or `null` for nothing. */
  setNewWorkSeed(seed: NewWorkSeed | null): void;
  /** Drop the seed once the form has taken it, so a remount does not lay it again. */
  clearNewWorkSeed(): void;
  setEditorEditing(editing: boolean): void;
  setPanelWidth(width: number): void;
  /** Open the console, on `selected` when given. */
  openConsole(selected?: OperationId): void;
  closeConsole(): void;
  /** Show `id`'s log in the console. */
  selectOperation(id: OperationId): void;
  setConsoleHeight(height: number): void;
  /** Open the gate jobs, marking `jobId` when given. */
  openGates(jobId?: string): void;
  closeGates(): void;
  /** Open the Budget chart on `account`'s seven-day window. Empty is the Claude account. */
  openUsage(account: string): void;
  closeUsage(): void;
  dismissWelcome(): void;
  /** Put a wait aside: see `UiState.later`. */
  answerLater(key: string): void;
  /** Bring a wait put aside back. */
  review(key: string): void;
  /** Keep the reading tab `key` beside the main view: see `UiState.splitHeldFor`. */
  holdSplit(key: string | null): void;
}

/** The store's tabs, with the active one the location names. */
const tabState = (ui: UiState, activeTabKey: string | null): TabState => ({
  tabs: ui.tabs,
  activeTabKey,
  tabRecency: ui.tabRecency,
  splitTabs: ui.splitTabs,
});

/** `ui` with a tab state laid over it. The active tab is the location's, so it stays out. */
const withTabs = (ui: UiState, { tabs, tabRecency, splitTabs }: TabState): UiState => ({
  ...ui,
  tabs,
  tabRecency,
  splitTabs,
});

/** Where the open tabs are kept across a refresh. Per window: a copied link opens its own. */
const TABS_STORAGE_KEY = 'mael-tabs';

/** The part of the store a refresh keeps: the open tabs, so the panel comes back as it was. */
type Kept = { ui: Pick<UiState, 'tabs' | 'tabRecency' | 'splitTabs'> };

/**
 * One store for what is not fetched: UI state, the connection state and the
 * open transcripts. The world itself lives in the query cache.
 */
export const useAppStore = create<AppStore>()(
  persist(
    (set, get) => ({
      ui: initialUiState(),
      connection: 'connecting',
      transcripts: {},
      setConnection: (connection) => set({ connection }),
      setTranscript: (agentId, state) =>
        set((s) => ({ transcripts: { ...s.transcripts, [agentId]: state } })),
      dropTranscript: (agentId) =>
        set((s) => {
          if (!(agentId in s.transcripts)) return s;
          const transcripts = { ...s.transcripts };
          delete transcripts[agentId];
          return { transcripts };
        }),
      reset: () => set({ ui: initialUiState(), transcripts: {}, connection: 'connecting' }),
      setPanel: (panel) => set((s) => (s.ui.panel === panel ? s : { ui: { ...s.ui, panel } })),
      // Opening a tab always shows the panel: a link must show what it opened.
      openTab: (tab) =>
        set((s) => {
          const ui = withTabs(s.ui, openTabIn(tabState(s.ui, null), tab));
          return { ui: { ...ui, panel: ui.panel === 'hidden' ? 'beside' : ui.panel } };
        }),
      toggleSplit: (key, groupOf, active) => {
        const next = toggleSplitIn(tabState(get().ui, active), key, groupOf);
        set((s) => ({ ui: withTabs(s.ui, next) }));
        return next.activeTabKey;
      },
      closeTabs: (keys, groupOf, active) => {
        const next = closeTabsIn(tabState(get().ui, active), keys, groupOf);
        set((s) => ({ ui: withTabs(s.ui, next) }));
        return next.activeTabKey;
      },
      setNewWorkSeed: (newWorkSeed) => set((s) => ({ ui: { ...s.ui, newWorkSeed } })),
      setEditorEditing: (editorEditing) => set((s) => ({ ui: { ...s.ui, editorEditing } })),
      clearNewWorkSeed: () =>
        set((s) => (s.ui.newWorkSeed ? { ui: { ...s.ui, newWorkSeed: null } } : s)),
      setPanelWidth: (panelWidth) => set((s) => ({ ui: { ...s.ui, panelWidth } })),
      openConsole: (selected) =>
        set((s) => ({
          ui: {
            ...s.ui,
            console: { ...s.ui.console, open: true, selected: selected ?? s.ui.console.selected },
          },
        })),
      closeConsole: () =>
        set((s) => ({ ui: { ...s.ui, console: { ...s.ui.console, open: false } } })),
      selectOperation: (selected) =>
        set((s) => ({ ui: { ...s.ui, console: { ...s.ui.console, selected } } })),
      setConsoleHeight: (height) =>
        set((s) => ({ ui: { ...s.ui, console: { ...s.ui.console, height } } })),
      openGates: (jobId) =>
        set((s) => ({ ui: { ...s.ui, gates: { open: true, jobId: jobId ?? null } } })),
      closeGates: () => set((s) => ({ ui: { ...s.ui, gates: { open: false, jobId: null } } })),
      openUsage: (account) => set((s) => ({ ui: { ...s.ui, usage: { open: true, account } } })),
      closeUsage: () => set((s) => ({ ui: { ...s.ui, usage: { open: false, account: '' } } })),
      dismissWelcome: () => set((s) => ({ ui: { ...s.ui, welcomeDismissed: true } })),
      answerLater: (key) =>
        set((s) =>
          s.ui.later.includes(key) ? s : { ui: { ...s.ui, later: [...s.ui.later, key] } },
        ),
      review: (key) =>
        set((s) =>
          s.ui.later.includes(key)
            ? { ui: { ...s.ui, later: s.ui.later.filter((k) => k !== key) } }
            : s,
        ),
      holdSplit: (splitHeldFor) =>
        set((s) => (s.ui.splitHeldFor === splitHeldFor ? s : { ui: { ...s.ui, splitHeldFor } })),
    }),
    {
      name: TABS_STORAGE_KEY,
      // Bump when `PanelTab` changes shape: a kept set of another version is dropped.
      version: 1,
      storage: createJSONStorage(() => sessionStorage),
      partialize: ({ ui }): Kept => ({
        ui: { tabs: ui.tabs, tabRecency: ui.tabRecency, splitTabs: ui.splitTabs },
      }),
      // Laid over the UI state, not in place of it: the rest of it is not kept.
      merge: (kept, current) => ({
        ...current,
        ui: { ...current.ui, ...(kept as Kept | undefined)?.ui },
      }),
    },
  ),
);

/**
 * Reset the store as a page load leaves it: empty, but for the tabs a refresh keeps. A fresh
 * `reset` would write its empty tabs over them. Returns whether any were kept.
 *
 * Session storage answers at once, so the kept tabs are in the store when this returns.
 */
export function resetToPageLoad(): boolean {
  const kept = sessionStorage.getItem(TABS_STORAGE_KEY);
  useAppStore.getState().reset();
  if (!kept) return false;
  sessionStorage.setItem(TABS_STORAGE_KEY, kept);
  void useAppStore.persist.rehydrate();
  return true;
}
