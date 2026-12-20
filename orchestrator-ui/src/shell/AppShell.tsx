import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { useWorld } from '../api/useWorld';
import { Desk } from './Desk';
import { CommList } from '../comms/CommList';
import { ProjectList } from '../projects/ProjectList';
import { Panel } from '../panel/Panel';
import { NewWork } from '../newwork/NewWork';
import { CommOverlay } from '../comms/CommOverlay';
import { TaskEditor } from '../tasklist/TaskEditor';
import { TaskList } from '../tasklist/TaskList';
import { NeedsYou } from '../needs/NeedsYou';
import { useLayoutMode } from '../layout/useLayoutMode';
import { useBody } from '../layout/useBody';
import { useLocSync } from '../nav/useLocSync';
import { usePushSync } from '../push/usePushSync';
import { useOpenLinkMessages } from '../push/openLinkMessages';
import { usePresenceReports } from '../push/presence';
import { useLoc } from '../nav/useNav';
import { useAppStore } from '../store/store';
import { Console } from '../console/Console';
import { ConsoleStrip } from '../console/ConsoleStrip';
import { useConsoleKey } from '../console/useConsole';
import { usePresence } from '../ui/usePresence';
import { ConnectionBanner } from './ConnectionBanner';
import { HostBanner } from './HostBanner';
import { NewBuildBanner } from './NewBuildBanner';
import { MobileShell } from './MobileShell';
import { OpenItemSplit } from './OpenItem';
import { GatesOverlay } from './GatesDialog';
import { UsageOverlay } from './UsageDialog';
import { ProjectOverlays } from './ProjectOverlays';
import { TopBar } from './TopBar';
import { PerfArea } from '../perf/PerfArea';
import styles from './AppShell.module.css';

/** Room for the worktree sidebar, about 150px, beside a strip still wide enough to read. */
const MIN_PANEL_WIDTH = 480;
/** The main view that stays visible however wide the panel is dragged, so the grip stays reachable. */
const MIN_MAIN_STRIP = 48;
const clamp = (width: number) =>
  Math.max(MIN_PANEL_WIDTH, Math.min(window.innerWidth - MIN_MAIN_STRIP, width));

/**
 * The app under the top bar, in one of the three layouts of `LayoutMode`. The narrow layout
 * is a stack of screens, with its own shell.
 */
export function AppShell() {
  useLocSync();
  usePushSync();
  useOpenLinkMessages();
  usePresenceReports();
  return (
    <PerfArea id="app">{useLayoutMode() === 'narrow' ? <MobileShell /> : <BodyShell />}</PerfArea>
  );
}

/**
 * The wide and the medium layout: the location's main view on the left, and the panel on
 * the right. See `layout/useBody.ts`.
 */
function BodyShell() {
  const body = useBody();
  const panelWidth = useAppStore((s) => s.ui.panelWidth);
  // Above the views, so the list's scrolling box cannot clip it.
  const { view, edit: editingTaskId, newWork: newWorkOpen } = useLoc();
  const { status } = useWorld();
  const consoleOpen = useAppStore((s) => s.ui.console.open);
  useConsoleKey();
  // The drawer stays in the page while it drops out, and the strip waits for it.
  const drawerRef = useRef<HTMLElement>(null);
  const drawer = usePresence(consoleOpen, drawerRef);
  // Re-render on resize: the clamp and the half-window default both read `innerWidth`.
  const [, resized] = useState(0);
  useEffect(() => {
    const onResize = () => resized((n) => n + 1);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const split = body.view && body.panel;
  // On its own pane the open task sits in a slot beside the list; elsewhere it is a side sheet.
  const slotted = body.view && view === 'list';
  const width = clamp(panelWidth ?? window.innerWidth / 2);
  const panelRef = useRef<HTMLElement>(null);
  return (
    <div className={styles.shell}>
      <PerfArea id="topbar">
        <TopBar />
      </PerfArea>
      <ConnectionBanner hasData={status === 'ready'} />
      <HostBanner />
      <NewBuildBanner />
      <main className={styles.body}>
        {body.view && (
          <section key={view} className={styles.view} data-testid="main-view">
            {view === 'desk' ? (
              <PerfArea id="desk">
                <Desk />
              </PerfArea>
            ) : view === 'comms' ? (
              <CommList place="slot" />
            ) : view === 'projects' ? (
              <ProjectList />
            ) : view === 'needs' ? (
              <NeedsYou />
            ) : editingTaskId ? (
              <OpenItemSplit>
                <TaskList />
                <TaskEditor key={editingTaskId} taskId={editingTaskId} place="slot" />
              </OpenItemSplit>
            ) : (
              <TaskList />
            )}
          </section>
        )}
        {split && <Grip width={width} panel={panelRef} />}
        {/* Hidden rather than unmounted: a session tab holds its scroll
            position, window floor and pending waits across a hide. */}
        <PerfArea id="panel">
          <Panel
            ref={panelRef}
            hidden={!body.panel}
            className={styles.panel}
            style={split ? { flex: 'none', width } : undefined}
          />
        </PerfArea>
        {drawer.mounted && (
          <PerfArea id="console">
            <Console layout="drawer" open={!drawer.leaving} ref={drawerRef} />
          </PerfArea>
        )}
      </main>
      <PerfArea id="console-strip">
        <ConsoleStrip covered={drawer.mounted} />
      </PerfArea>
      {/* Before the editor and New work: a modal mounted later sits on top, and both open over
          the Project dialog. */}
      <PerfArea id="overlays">
        <ProjectOverlays />
        {/* After the project dialogs, so the Gate jobs dialog opens over them. */}
        <GatesOverlay />
        <UsageOverlay />
        {editingTaskId && !slotted && (
          <TaskEditor key={editingTaskId} taskId={editingTaskId} place="side" />
        )}
        {/* After the task editor: its comm chips open a comm over it. */}
        {!(body.view && view === 'comms') && <CommOverlay place="side" />}
        {newWorkOpen && <NewWork />}
      </PerfArea>
    </div>
  );
}

/**
 * The gap between the main view and the panel. A drag on it resizes the panel.
 *
 * During a drag it sets the panel element's width once a frame, and sets the store once, on
 * release: a store write re-renders the whole shell. Container queries still reflow the panel.
 */
function Grip({ width, panel }: { width: number; panel: RefObject<HTMLElement | null> }) {
  const setPanelWidth = useAppStore((s) => s.setPanelWidth);
  const onPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const grip = e.currentTarget;
      const startX = e.clientX;
      const startWidth = width;
      let next: number | null = null;
      let frame = 0;
      // Capturing the pointer keeps the drag alive when it leaves the window.
      grip.setPointerCapture?.(e.pointerId);
      const onMove = (ev: PointerEvent) => {
        next = clamp(startWidth - (ev.clientX - startX));
        if (frame) return;
        frame = requestAnimationFrame(() => {
          frame = 0;
          if (panel.current && next !== null) panel.current.style.width = `${next}px`;
        });
      };
      const onEnd = () => {
        cancelAnimationFrame(frame);
        frame = 0;
        if (next !== null) setPanelWidth(next);
        grip.removeEventListener('pointermove', onMove);
        grip.removeEventListener('pointerup', onEnd);
        grip.removeEventListener('pointercancel', onEnd);
      };
      grip.addEventListener('pointermove', onMove);
      grip.addEventListener('pointerup', onEnd);
      grip.addEventListener('pointercancel', onEnd);
    },
    [width, panel, setPanelWidth],
  );
  return (
    <div
      className={styles.grip}
      data-testid="grip"
      onPointerDown={onPointerDown}
      aria-hidden="true"
    />
  );
}
