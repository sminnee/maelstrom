import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useWorld } from '../api/useWorld';
import { useOwnHost } from '../api/host';
import { DeckList } from '../deck/DeckList';
import { ChangesTab } from '../changes/ChangesTab';
import { DocsTab } from '../docs/DocsTab';
import { CommList } from '../comms/CommList';
import { ForemanTab } from '../foreman/ForemanTab';
import { ProjectList } from '../projects/ProjectList';
import { DocumentTab } from '../documents/DocumentTab';
import { ExpandedCard } from '../canvas/ExpandedCard';
import { noFilters, showsProject } from '../selectors/filters';
import { tabNodeId } from '../selectors/tabs';
import { NewWork } from '../newwork/NewWork';
import { useDeck } from '../deck/useDeck';
import { deriveGraph, nodeTitle, nodeWorktree, type GraphNode } from '../selectors/graph';
import type { WorldView } from '../selectors/world';
import type { ScreenTab } from '../panel/nodeTabs';
import { SheetMenu } from '../worktrees/WorktreeControls';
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
import { FilterIconButton } from './FilterButton';
import { IconButton } from '../ui/IconButton';
import { HostBanner } from './HostBanner';
import { NewBuildBanner } from './NewBuildBanner';
import { GatesOverlay } from './GatesDialog';
import { UsageOverlay } from './UsageDialog';
import { ProjectOverlays } from './ProjectOverlays';
import { type ScreenChrome, ScreenChromeContext } from './screenChromeContext';
import { ScreenSheet } from './ScreenChrome';
import { ScreenHead } from './ScreenHead';
import { SheetHead, TopBar } from './TopBar';
import styles from './MobileShell.module.css';

/**
 * The narrow layout: one screen at a time.
 *
 * There is no canvas and no panel. The view is the ground, with the **Foot bar** under it. Over
 * it the location's card draws as a node's detail, or its panel tab as a session, a document or
 * a worktree's changes. Each such screen has the **Screen head**: Back goes to the view, and the
 * **Node tabs** move between the screens of one node. A dev env tab has no screen.
 *
 * A swipe in from the right edge opens the screen's side sheet: Filters on a view, More on a
 * pushed screen.
 *
 * The desk is the deck list. A phone has no other **Desk mode**, so a graph or a kanban path is
 * replaced with the same location in list mode. The viewport is only known at render, so a
 * route cannot do it.
 */
export function MobileShell() {
  const { view, mode, card, panel, edit: editingTaskId, newWork: newWorkOpen } = useLoc();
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
  const notList = view === 'desk' && mode !== 'list';
  const worktreeCard = card?.kind === 'worktree';
  useEffect(() => {
    // Only the graph draws a worktree card, so the list drops it.
    if (notList) go({ mode: 'list', ...(worktreeCard && { card: null }) }, { replace: true });
  }, [notList, worktreeCard, go]);
  const onBack = useCallback(() => {
    if (consoleOpen) closeConsole();
    else go({ card: null, panel: null }, { close: true });
  }, [go, consoleOpen, closeConsole]);
  const node = useScreenNode(top);
  const title = useScreenTitle(top, node);
  const { chrome, setSheetTarget } = useChrome(top);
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
        {top && chrome ? (
          <ScreenHead
            node={node}
            title={title}
            open={top.kind === 'detail' || top.kind === 'console' ? null : top}
            onBack={onBack}
            sheetOpen={chrome.sheetOpen}
            onMore={chrome.openSheet}
          />
        ) : (
          <TopBar
            tools={
              view === 'desk' && (
                <>
                  <FilterIconButton open={filtersOpen} onOpen={() => openFilters(false)} />
                  <IconButton
                    label="Search"
                    icon="search"
                    aria-haspopup="dialog"
                    onClick={() => openFilters(true)}
                  />
                </>
              )
            }
          />
        )}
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
            <Screen screen={top} onBack={onBack} />
          ) : view === 'desk' ? (
            <DeckList />
          ) : view === 'comms' ? (
            <CommList place="centre" />
          ) : view === 'projects' ? (
            <ProjectList />
          ) : view === 'needs' ? (
            <NeedsYou />
          ) : (
            <TaskList
              tools={{
                filtersOpen,
                onFilters: () => openFilters(false),
                onSearch: () => openFilters(true),
              }}
            />
          )}
        </main>
        {/* Over the view only: a pushed screen has its head and no foot. */}
        {!top && <ConsoleStrip />}
        {!top && <FootBar />}
        {chrome?.sheetOpen && (
          <SideSheet label="More" onClose={chrome.closeSheet} head={<SheetHead />}>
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
type MobileScreen = { kind: 'detail'; nodeId: string } | { kind: 'console' } | ScreenTab;

/** One object, so the side sheet's screen stays the console across renders. */
const CONSOLE_SCREEN: MobileScreen = { kind: 'console' };

/**
 * The chrome state of the pushed screen `top`, or `null` on the deck, and the
 * callback ref that sets its sheet target. It stays out of the context value:
 * a screen portals into the target, it never sets it.
 *
 * The sheet is open for one screen, so a screen change, Back included, closes
 * it with no effect to run.
 */
function useChrome(top: MobileScreen | undefined) {
  const [sheet, setSheetTarget] = useState<HTMLElement | null>(null);
  const [sheetFor, setSheetFor] = useState<MobileScreen | null>(null);
  const sheetOpen = top !== undefined && sheetFor === top;
  const openSheet = useCallback(() => setSheetFor(top ?? null), [top]);
  const closeSheet = useCallback(() => setSheetFor(null), []);
  const chrome = useMemo(
    () =>
      top
        ? ({
            sheet: sheetOpen ? sheet : null,
            sheetOpen,
            openSheet,
            closeSheet,
          } satisfies ScreenChrome)
        : null,
    [top, sheet, sheetOpen, openSheet, closeSheet],
  );
  return { chrome, setSheetTarget };
}

/**
 * The node a pushed screen is of: the card's, else the one the panel tab belongs to. Every
 * node, not only those the Desk filters draw: a link may open a tab of any node. The console
 * and Chat are of no node.
 */
function useScreenNode(screen: MobileScreen | undefined): GraphNode | undefined {
  const { world } = useWorld();
  const { expandedNodeId } = useCard();
  const nodes = useMemo(() => deriveGraph(world, { filters: noFilters() }).nodes, [world]);
  if (!screen || screen.kind === 'console' || screen.kind === 'foreman') return undefined;
  if (screen.kind === 'detail') return nodes.find((n) => n.id === screen.nodeId);
  if (expandedNodeId) return nodes.find((n) => n.id === expandedNodeId);
  return tabNode(world, nodes, screen);
}

/** The node a panel tab belongs to: its agent's, its document's, or its worktree's task. */
function tabNode(world: WorldView, nodes: GraphNode[], tab: ScreenTab): GraphNode | undefined {
  switch (tab.kind) {
    case 'session':
    case 'document': {
      const id = tabNodeId(world, tab);
      return nodes.find((n) => n.id === id);
    }
    case 'changes':
      return (
        nodes.find((n) => n.task && nodeWorktree(world, n)?.id === tab.worktreeId) ??
        nodes.find((n) => nodeWorktree(world, n)?.id === tab.worktreeId)
      );
    default:
      return undefined;
  }
}

/** What a pushed screen is, for the screen head: its node's title, else the screen's name. */
function useScreenTitle(screen: MobileScreen | undefined, node: GraphNode | undefined): string {
  const { world } = useWorld();
  const { idPrefix } = useOwnHost();
  if (node) return nodeTitle(node, idPrefix);
  switch (screen?.kind) {
    case 'console':
      return 'Console';
    case 'session':
      return 'Session';
    case 'changes':
      return 'Changes';
    case 'docs':
      return 'Docs';
    case 'foreman':
      return 'Chat';
    case 'document':
      return world.documents[screen.documentId]?.title ?? 'Document';
    default:
      return '';
  }
}

/** One pushed screen. The screen head carries what it is and Back. */
function Screen({ screen, onBack }: { screen: MobileScreen; onBack: () => void }) {
  return (
    <div className={styles.screen}>
      <div className={styles.screenBody}>
        {screen.kind === 'detail' ? (
          <Detail nodeId={screen.nodeId} onDone={onBack} />
        ) : screen.kind === 'console' ? (
          <Console layout="screen" />
        ) : screen.kind === 'session' ? (
          <SessionTab key={screen.agentId} agentId={screen.agentId} />
        ) : screen.kind === 'changes' ? (
          <ChangesTab key={screen.worktreeId} worktreeId={screen.worktreeId} />
        ) : screen.kind === 'docs' ? (
          <DocsTab
            key={screen.project}
            project={screen.project}
            path={screen.path}
            fragment={screen.fragment}
          />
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
 * A node's detail, full-screen: the Task tab. It renders the same body the canvas card does,
 * so the two surfaces cannot drift on what a node says. The worktree's actions are in the side
 * sheet.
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
      {where && !where.isClosed && (
        <ScreenSheet>
          <SheetMenu worktree={where} />
        </ScreenSheet>
      )}
    </div>
  );
}
