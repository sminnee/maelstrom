import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { ReactFlowProvider } from '@xyflow/react';
import { useWorld } from '../api/useWorld';
import { Desk } from './Desk';
import { CommList } from '../comms/CommList';
import { ForemanPane } from '../foreman/ForemanPane';
import { ProjectList } from '../projects/ProjectList';
import { Panel } from '../panel/Panel';
import { NewWork } from '../newwork/NewWork';
import { CommOverlay } from '../comms/CommOverlay';
import { TaskEditor } from '../tasklist/TaskEditor';
import { TaskList } from '../tasklist/TaskList';
import { useLayoutMode } from '../layout/useLayoutMode';
import { useShowing } from '../layout/useShowing';
import { useLocSync } from '../nav/useLocSync';
import { useLoc } from '../nav/useNav';
import { useAppStore } from '../store/store';
import type { Pane, Side, View } from '../store/uiSlice';
import { Console } from '../console/Console';
import { ConsoleStrip } from '../console/ConsoleStrip';
import { useConsoleKey } from '../console/useConsole';
import { usePresence } from '../ui/usePresence';
import { ConnectionBanner } from './ConnectionBanner';
import { HostBanner } from './HostBanner';
import { NewBuildBanner } from './NewBuildBanner';
import { MobileShell } from './MobileShell';
import { GatesOverlay } from './GatesDialog';
import { UsageOverlay } from './UsageDialog';
import { ProjectOverlays } from './ProjectOverlays';
import { TopBar } from './TopBar';
import styles from './AppShell.module.css';

/** Room for the worktree sidebar, about 150px, beside a strip still wide enough to read. */
const MIN_PANEL_WIDTH = 480;
/** The left slot that stays visible however wide the right one is dragged, so the grip stays reachable. */
const MIN_MAIN_STRIP = 48;
const clamp = (width: number) =>
  Math.max(MIN_PANEL_WIDTH, Math.min(window.innerWidth - MIN_MAIN_STRIP, width));

const MAIN_VIEWS: View[] = ['desk', 'list', 'comms', 'projects', 'foreman'];

/**
 * The app under the top bar, in one of the three layouts of `LayoutMode`.
 *
 * The branch is here, in TypeScript, because a media query cannot unmount
 * React Flow — and the narrow layout must not mount it at all.
 */
export function AppShell() {
  useLocSync();
  if (useLayoutMode() === 'narrow') return <MobileShell />;
  return <SlotShell />;
}

/** The wide and the medium layout: every showing pane, each in its slot. */
function SlotShell() {
  const showing = useShowing();
  const anchors = useAppStore((s) => s.ui.anchors);
  const panelWidth = useAppStore((s) => s.ui.panelWidth);
  // Above the views, so the list's scrolling box cannot clip it.
  const { edit: editingTaskId, newWork: newWorkOpen } = useLoc();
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

  const split = showing.length === 2;
  const width = clamp(panelWidth ?? window.innerWidth / 2);
  // The slot is set by `order`, not by JSX position: a pane that changes side
  // must move, not remount.
  const slot = (pane: Pane): { 'data-slot': Side; style: CSSProperties } => {
    const side = anchors[pane];
    return {
      'data-slot': side,
      style:
        split && side === 'right'
          ? { order: 2, flex: 'none', width }
          : { order: side === 'left' ? 0 : 2 },
    };
  };
  // The provider stays outside the switch: the attention chip fits the view
  // from the top bar, whichever view is showing.
  return (
    <ReactFlowProvider>
      <div className={styles.shell}>
        <TopBar />
        <ConnectionBanner hasData={status === 'ready'} />
        <HostBanner />
        <NewBuildBanner />
        <main className={styles.body}>
          {MAIN_VIEWS.filter((view) => showing.includes(view)).map((view) => (
            <section key={view} className={styles.slot} {...slot(view)}>
              {view === 'desk' ? (
                <Desk />
              ) : view === 'comms' ? (
                <CommList />
              ) : view === 'projects' ? (
                <ProjectList />
              ) : view === 'foreman' ? (
                <ForemanPane />
              ) : (
                <TaskList />
              )}
            </section>
          ))}
          {split && <Grip width={width} />}
          {/* Hidden rather than unmounted: a session tab holds its scroll
              position, window floor and pending waits across a toggle. */}
          <Panel hidden={!showing.includes('tabs')} {...slot('tabs')} />
          {drawer.mounted && <Console layout="drawer" open={!drawer.leaving} ref={drawerRef} />}
        </main>
        <ConsoleStrip covered={drawer.mounted} />
        {/* Before the editor and New work: a modal mounted later sits on top, and both open over
            the Project dialog. */}
        <ProjectOverlays />
        {/* After the project dialogs, so the Gate jobs dialog opens over them. */}
        <GatesOverlay />
        <UsageOverlay />
        {editingTaskId && <TaskEditor key={editingTaskId} taskId={editingTaskId} />}
        {/* After the task editor: its comm chips open a comm over it. */}
        <CommOverlay />
        {newWorkOpen && <NewWork />}
      </div>
    </ReactFlowProvider>
  );
}

/** The line between two open slots. A drag on it resizes the right one. */
function Grip({ width }: { width: number }) {
  const setPanelWidth = useAppStore((s) => s.setPanelWidth);
  const onPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const grip = e.currentTarget;
      const startX = e.clientX;
      const startWidth = width;
      // Capturing the pointer keeps the drag alive when it leaves the window.
      grip.setPointerCapture?.(e.pointerId);
      const onMove = (ev: PointerEvent) => {
        setPanelWidth(clamp(startWidth - (ev.clientX - startX)));
      };
      const onEnd = () => {
        grip.removeEventListener('pointermove', onMove);
        grip.removeEventListener('pointerup', onEnd);
        grip.removeEventListener('pointercancel', onEnd);
      };
      grip.addEventListener('pointermove', onMove);
      grip.addEventListener('pointerup', onEnd);
      grip.addEventListener('pointercancel', onEnd);
    },
    [width, setPanelWidth],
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
