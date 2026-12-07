import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useWorld } from '../api/useWorld';
import { useOwnHost } from '../api/host';
import { DeckList } from '../deck/DeckList';
import { DeskListTools } from '../deck/DeskListTools';
import { MobileGraph } from '../deck/MobileGraph';
import { ChangesTab } from '../changes/ChangesTab';
import { CommList } from '../comms/CommList';
import { ForemanTab } from '../foreman/ForemanTab';
import { ProjectList } from '../projects/ProjectList';
import { DocumentTab } from '../documents/DocumentTab';
import { ExpandedCard } from '../canvas/ExpandedCard';
import { TabPicker } from '../panel/TabPicker';
import { TaskBar } from '../panel/TaskBar';
import { showsProject } from '../selectors/filters';
import { NewWork } from '../newwork/NewWork';
import { useDeck } from '../deck/useDeck';
import { nodeTitle, nodeWorktree } from '../selectors/graph';
import type { PanelTab } from '../store/uiSlice';
import { CommOverlay } from '../comms/CommOverlay';
import { TaskEditor } from '../tasklist/TaskEditor';
import { TaskList } from '../tasklist/TaskList';
import { SessionTab } from '../session/SessionTab';
import { useCard } from '../nav/useCard';
import { useGo, useLoc } from '../nav/useNav';
import { useEdgeSwipe } from '../gesture/useEdgeSwipe';
import { SideSheet } from '../ui/SideSheet';
import { Console } from '../console/Console';
import { ConsoleStrip } from '../console/ConsoleStrip';
import { useConsoleKey } from '../console/useConsole';
import { useAppStore } from '../store/store';
import { NeedsYou } from '../needs/NeedsYou';
import { ConnectionBanner } from './ConnectionBanner';
import { FootBar } from './FootBar';
import { FilterBar } from './FilterBar';
import { HostBanner } from './HostBanner';
import { NewBuildBanner } from './NewBuildBanner';
import { GatesOverlay } from './GatesDialog';
import { UsageOverlay } from './UsageDialog';
import { ProjectOverlays } from './ProjectOverlays';
import { type ScreenChrome, ScreenChromeContext } from './screenChromeContext';
import { SheetHead, TopBar } from './TopBar';
import styles from './MobileShell.module.css';

/**
 * The narrow layout: one screen at a time.
 *
 * There is no canvas and no panel. The view is the ground; over it the location's card draws
 * as a node's detail, and over that its panel tab as a session, a document or a worktree's
 * changes. Close closes the top screen. From a detail it also drops a dev env tab, which has no
 * screen, so it goes to the view.
 *
 * A swipe in from the right edge opens the screen's side sheet: Filters on a view, More on a
 * pushed screen.
 *
 * The desk is the deck list in list mode and the **Mobile graph** in graph mode. A phone has no
 * kanban, so a kanban path is replaced with the same location in list mode. The viewport is
 * only known at render, so a route cannot do it.
 */
export function MobileShell() {
  const { view, mode, panel, edit: editingTaskId, newWork: newWorkOpen } = useLoc();
  const { expandedNodeId } = useCard();
  const { status } = useWorld();
  // A worktree's card has no narrow screen, nor has a dev env tab.
  const detail = useMemo(
    (): MobileScreen | undefined =>
      expandedNodeId ? { kind: 'detail', nodeId: expandedNodeId } : undefined,
    [expandedNodeId],
  );
  const consoleOpen = useAppStore((s) => s.ui.console.open);
  const closeConsole = useAppStore((s) => s.closeConsole);
  useConsoleKey();
  // The console is pushed over whatever screen is up, and closes back to it.
  const top = consoleOpen ? CONSOLE_SCREEN : panel && panel.kind !== 'devenv' ? panel : detail;
  const go = useGo();
  // A phone has no room for the kanban's columns: its path draws the list.
  const kanban = view === 'desk' && mode === 'kanban';
  useEffect(() => {
    if (kanban) go({ mode: 'list' }, { replace: true });
  }, [kanban, go]);
  // A panel tab closes to the detail under it, and the detail to the view.
  const panelOnTop = top !== detail;
  const onClose = useCallback(() => {
    if (consoleOpen) closeConsole();
    else go(panelOnTop ? { panel: null } : { card: null, panel: null }, { close: true });
  }, [go, panelOnTop, consoleOpen, closeConsole]);
  const title = useScreenTitle(top);
  const { chrome, setActionsTarget, setSheetTarget } = useChrome(top);
  const [filtersOpen, setFiltersOpen] = useState(false);
  // The search tool opens the Filters sheet with its Search field focused.
  const [searchFirst, setSearchFirst] = useState(false);
  const filterBody = useRef<HTMLDivElement>(null);
  // The bar's Search field, read when the sheet opens: the bar draws it deep inside.
  const searchField = useMemo(
    () => ({
      get current() {
        return filterBody.current?.querySelector<HTMLElement>('input[type="search"]') ?? null;
      },
    }),
    [],
  );
  const openFilters = (search: boolean) => {
    setSearchFirst(search);
    setFiltersOpen(true);
  };
  const edgeSwipe = useEdgeSwipe(() => (chrome ? chrome.openSheet() : openFilters(false)));
  const sheetOpen = chrome ? chrome.sheetOpen : filtersOpen;
  return (
    <ScreenChromeContext.Provider value={chrome}>
      <div className={styles.shell}>
        <TopBar
          actionsTarget={setActionsTarget}
          filters={
            view === 'list' ? { open: filtersOpen, onOpen: () => openFilters(false) } : undefined
          }
          strip={
            top && chrome
              ? {
                  title: chrome.title ?? title,
                  onClose,
                  sheetOpen: chrome.sheetOpen,
                  onMore: chrome.openSheet,
                }
              : undefined
          }
        />
        <ConnectionBanner hasData={status === 'ready'} />
        <HostBanner />
        <NewBuildBanner />
        <main className={styles.body}>
          {!sheetOpen && (
            <div
              className={styles.edge}
              data-testid="edge-swipe"
              aria-hidden="true"
              {...edgeSwipe}
            />
          )}
          {top ? (
            <Screen screen={top} onClose={onClose} />
          ) : view === 'desk' ? (
            <div className={styles.desk}>
              <DeskListTools
                filtersOpen={filtersOpen}
                onFilters={() => openFilters(false)}
                onSearch={() => openFilters(true)}
              />
              {mode === 'graph' ? <MobileGraph /> : <DeckList />}
            </div>
          ) : view === 'comms' ? (
            <CommList place="centre" />
          ) : view === 'projects' ? (
            <ProjectList />
          ) : view === 'needs' ? (
            <NeedsYou />
          ) : (
            <TaskList />
          )}
        </main>
        {/* Over the view only: a pushed screen has one row of chrome. */}
        {!top && <ConsoleStrip />}
        {!top && <FootBar />}
        {chrome?.sheetOpen && (
          <SideSheet
            label="More"
            onClose={chrome.closeSheet}
            head={<SheetHead onClose={chrome.closeSheet} />}
          >
            <div className={styles.sheetBody} data-sheet ref={setSheetTarget} />
          </SideSheet>
        )}
        {filtersOpen && !top && (
          <SideSheet
            label="Filters"
            onClose={() => setFiltersOpen(false)}
            initialFocus={searchFirst ? searchField : undefined}
          >
            <div ref={filterBody}>
              <FilterBar layout="stack" />
            </div>
          </SideSheet>
        )}
        {/* Before the editor and New work: a modal mounted later sits on top, and both open over
            the Project dialog. */}
        <ProjectOverlays />
        {/* After the project dialogs, so the Gate jobs dialog opens over them. */}
        <GatesOverlay />
        <UsageOverlay />
        {editingTaskId && <TaskEditor key={editingTaskId} taskId={editingTaskId} place="centre" />}
        {/* After the task editor: its comm chips open a comm over it. */}
        {(view !== 'comms' || top) && <CommOverlay place="centre" />}
        {newWorkOpen && <NewWork />}
      </div>
    </ScreenChromeContext.Provider>
  );
}

/** One screen over the narrow layout's view: a node's detail, or a panel tab it has a screen for. */
type MobileScreen =
  { kind: 'detail'; nodeId: string } | { kind: 'console' } | Exclude<PanelTab, { kind: 'devenv' }>;

/** One object, so the side sheet's screen stays the console across renders. */
const CONSOLE_SCREEN: MobileScreen = { kind: 'console' };

/**
 * The chrome state of the pushed screen `top`, or `null` on the deck, and the
 * callback refs that set its two DOM targets. They stay out of the context
 * value: a screen portals into a target, it never sets one.
 *
 * The sheet is open for one screen, so a screen change, Close included, closes
 * it with no effect to run.
 */
function useChrome(top: MobileScreen | undefined) {
  const [title, setTitle] = useState<string | null>(null);
  const [actions, setActionsTarget] = useState<HTMLElement | null>(null);
  const [sheet, setSheetTarget] = useState<HTMLElement | null>(null);
  const [sheetFor, setSheetFor] = useState<MobileScreen | null>(null);
  const sheetOpen = top !== undefined && sheetFor === top;
  const openSheet = useCallback(() => setSheetFor(top ?? null), [top]);
  const closeSheet = useCallback(() => setSheetFor(null), []);
  const chrome = useMemo(
    () =>
      top
        ? ({
            title,
            setTitle,
            actions,
            sheet: sheetOpen ? sheet : null,
            sheetOpen,
            openSheet,
            closeSheet,
          } satisfies ScreenChrome)
        : null,
    [top, title, actions, sheet, sheetOpen, openSheet, closeSheet],
  );
  return { chrome, setActionsTarget, setSheetTarget };
}

/** What a pushed screen is, for the screen strip, when the screen names nothing better. */
function useScreenTitle(screen: MobileScreen | undefined): string {
  const { world } = useWorld();
  const node = useDeck().byId.get(screen?.kind === 'detail' ? screen.nodeId : '');
  const { idPrefix } = useOwnHost();
  switch (screen?.kind) {
    case 'detail':
      return node ? nodeTitle(node, idPrefix) : '';
    case 'console':
      return 'Console';
    case 'session':
      return 'Session';
    case 'changes':
      return 'Changes';
    case 'foreman':
      return 'Chat';
    case 'document':
      return world.documents[screen.documentId]?.title ?? 'Document';
    default:
      return '';
  }
}

/** One pushed screen. The top bar carries what it is and Close. */
function Screen({ screen, onClose }: { screen: MobileScreen; onClose: () => void }) {
  return (
    <div className={styles.screen}>
      <div className={styles.screenBody}>
        {screen.kind === 'detail' ? (
          <Detail nodeId={screen.nodeId} onDone={onClose} />
        ) : screen.kind === 'console' ? (
          <Console layout="screen" />
        ) : screen.kind === 'session' ? (
          <SessionTab key={screen.agentId} agentId={screen.agentId} />
        ) : screen.kind === 'changes' ? (
          <ChangesTab key={screen.worktreeId} worktreeId={screen.worktreeId} />
        ) : screen.kind === 'foreman' ? (
          <ForemanTab />
        ) : (
          <DocumentTab
            key={screen.documentId}
            documentId={screen.documentId}
            version={screen.version}
            fragment={screen.fragment}
          />
        )}
      </div>
    </div>
  );
}

/**
 * A node's detail, full-screen. It renders the same body the canvas card does,
 * so the two surfaces cannot drift on what a node says, then the **Task bar** and
 * the tab picker of the node's worktree.
 *
 * The node is read from the deck rather than passed in, because a change
 * notice must reach it: the screen holds an id, and the world moves under it.
 */
function Detail({ nodeId, onDone }: { nodeId: string; onDone: () => void }) {
  const { world } = useWorld();
  const node = useDeck().byId.get(nodeId);
  const showProject = showsProject(useLoc().filters);
  const { idPrefix } = useOwnHost();
  const where = node && nodeWorktree(world, node);
  // The node has left the desk, or the world no longer holds it.
  if (!node) return <p className={styles.gone}>This work is no longer on the desk.</p>;
  return (
    <div className={styles.detail} role="dialog" aria-label={nodeTitle(node, idPrefix)}>
      <ExpandedCard node={node} showProject={showProject} onDone={onDone} />
      {/* The narrow layout has no panel, so the worktree facts and the tab picker sit under
          the detail: they reach the node's documents, sessions and changes. The detail holds
          the tools. */}
      {where && (
        <TaskBar worktree={where} tools={false}>
          <TabPicker worktree={where} openKeys={[]} />
        </TaskBar>
      )}
    </div>
  );
}
