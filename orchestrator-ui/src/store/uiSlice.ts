import type {
  AgentId,
  DocumentId,
  OperationId,
  ProjectId,
  TaskId,
  WorktreeId,
} from '../protocol/ids';

/**
 * One tab in the panel: a session, a document, a worktree's changes, or one of its running web
 * services. A task expands on the canvas instead.
 */
export type PanelTab =
  | { key: string; kind: 'session'; agentId: AgentId }
  /** `version` is an earlier version to read. `fragment` is a heading slug to scroll to. */
  | { key: string; kind: 'document'; documentId: DocumentId; version?: number; fragment?: string }
  | { key: string; kind: 'changes'; worktreeId: WorktreeId }
  | { key: string; kind: 'devenv'; worktreeId: WorktreeId; service: string }
  /**
   * The **Docs tab** of one project. `path` is the doc it shows, `''` for the first doc;
   * `fragment` is a heading slug to scroll to.
   */
  | { key: string; kind: 'docs'; project: ProjectId; path: string; fragment?: string }
  /** The **Foreman tab**. There is one foreman, so there is one key. */
  | { key: 'foreman'; kind: 'foreman' };

/**
 * A main view: the desk, every task, every comm, every project, or **Needs you**.
 *
 * Only `originsOf` in `selectors/filterOptions.ts` switches on this
 * exhaustively. Every other site must be edited by hand when it widens:
 * AppShell, MobileShell, FilterBar, `SCREENS` in `nav/location.ts`, and
 * the branch-naming views in `filterOptions`.
 */
export type View = 'desk' | 'list' | 'comms' | 'projects' | 'needs';

/**
 * What the body shows: `split` the main view and the panel, `rightOnly` the panel alone,
 * `leftOnly` the main view alone. A panel with no tab is off screen whatever this says.
 * `bodyLayout` in `layout/useBody.ts` draws it for each layout.
 *
 * On the wide layout, opening a tab and "Show the desk" only reveal a side: `leftOnly` or
 * `rightOnly` goes to `split`, never back. Only "Full width" and "Hide the panel" close a side.
 */
export type BodyShow = 'split' | 'rightOnly' | 'leftOnly';

/**
 * What a surface opens the new-work form on: a free agent in one worktree, which a **Worktree
 * card** starts, a task made from a comm and linked to it, or a task linked to a task node by its
 * (+) button.
 */
export type NewWorkSeed =
  | { kind: 'agent'; project: string; branch: string }
  | { kind: 'task'; project: string; title: string; draft: string; comms: string[] }
  /** The filters in force. An empty string names none. See `filterSeed` in `selectors/filters.ts`. */
  | { kind: 'filters'; project: string; branch: string; comms: string[] }
  /** A task that follows the tasks in `follows`, and that the tasks in `followedBy` follow. */
  | { kind: 'link'; project: string; follows: TaskId[]; followedBy: TaskId[] };

export interface UiState {
  /** What the body shows. Opening a tab shows the panel. */
  body: BodyShow;
  /** The open tabs. The active one is the location's `panel`: see `nav/location.ts`. */
  tabs: PanelTab[];
  /** Tab keys, most recently activated first. */
  tabRecency: string[];
  /**
   * Each worktree group's split tab, by group key: the tab the body shows in its right half,
   * beside the active tab. Never the active tab itself. See CONTEXT.md, "Split tab".
   */
  splitTabs: Record<string, string>;
  /**
   * What the new-work form opens on, when a surface opened it for one piece of work. The
   * location says whether the form is open; the draft itself is component state, as the
   * editor's is, so a keystroke does not publish to every subscriber of the store. It is also
   * held text — closing the form does not lose it. See `ui/useRetained.ts`.
   * The form lays it over its held draft, and keeps the rest of the draft.
   */
  newWorkSeed: NewWorkSeed | null;
  /**
   * Whether the task editor is in edit mode rather than view mode. A step to the next task keeps
   * it. The location says which task is open; the mode is a form state, so it stays here, as
   * `newWorkSeed` does.
   */
  editorEditing: boolean;
  /**
   * The panel's width in px while it is beside the main view, once dragged; `null`
   * is half the window. Not persisted across a reload.
   */
  panelWidth: number | null;
  /** The **Console**: whether it is open, and the operation it shows. Not kept across a reload. */
  console: ConsoleState;
  /** The Gate jobs dialog, from the usage popout: whether it is open, and the job it marks. */
  gates: GatesState;
  /** The **Budget chart**: whether it is open, and whose budget it draws. */
  usage: UsageState;
  /**
   * The user closed the **About box** this page load, so a world with no project does not
   * open it again. Not kept across a reload: a fresh load with no project greets again.
   */
  aboutDismissed: boolean;
  /**
   * The waits the user put aside with **Answer later** (see CONTEXT.md): a request id for an
   * agent's wait, or `reviewLaterKey` of a document's review.
   */
  later: string[];
}

export interface GatesState {
  open: boolean;
  /** The job the dialog marks, as a gate lozenge opened it; `null` marks none. */
  jobId: string | null;
}

export interface UsageState {
  open: boolean;
  /** Whose budget the chart draws, such as `Codex`. Empty is the Claude account. */
  account: string;
}

export interface ConsoleState {
  open: boolean;
  /** The operation whose log shows. `null` picks the first in the list. */
  selected: OperationId | null;
  /** The drawer's height in px once dragged; `null` is its default share of the body. */
  height: number | null;
}

export function initialUiState(): UiState {
  return {
    body: 'split',
    tabs: [],
    tabRecency: [],
    splitTabs: {},
    newWorkSeed: null,
    editorEditing: false,
    panelWidth: null,
    console: { open: false, selected: null, height: null },
    gates: { open: false, jobId: null },
    usage: { open: false, account: '' },
    aboutDismissed: false,
    later: [],
  };
}
