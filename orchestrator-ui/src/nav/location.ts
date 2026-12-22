import { generatePath, matchRoutes, type Params } from 'react-router';
import type { ProjectId, TaskId } from '../protocol/ids';
import { ZONES, type Zone } from '../protocol/progress';
import { TASK_STATUSES, type TaskStatus } from '../protocol/entities';
import { AGENT_STATUS_LABELS, noFilters, type Filters } from '../selectors/filters';
import { OPEN_STATUSES, noListFilters, type ListFilters } from '../selectors/taskList';
import { noWorktreeFilters, type WorktreeFilters } from '../selectors/worktrees';
import {
  changesTab,
  devEnvTab,
  docsTab,
  documentTab,
  foremanTab,
  sessionTab,
} from '../selectors/tabs';
import type { PanelTab, View } from '../store/uiSlice';
import { NARROW_QUERY } from '../layout/mediaQueries';

/**
 * The card the desk has open: a task's, a free agent's, or a worktree's. The narrow layout
 * draws it as the detail screen.
 */
export interface Card {
  kind: 'task' | 'agent' | 'worktree';
  id: string;
}

/** The **Location**, parsed from the URL. See docs/dev/orchestrator-ui.md, "The URL". */
export interface Loc {
  view: View;
  /**
   * How the desk draws. Off the desk the `desk` search value holds it, so a move back keeps it
   * and the wide layout's desk slot beside another view keeps drawing it.
   */
  mode: DeskMode;
  /** Only on the desk: a card is drawn on the canvas, and the deck list stands for it. */
  card: Card | null;
  /** The active panel tab. The narrow layout draws it as a screen over the card or the view. */
  panel: PanelTab | null;
  filters: Filters;
  listFilters: ListFilters;
  worktreeFilters: WorktreeFilters;
  /** The deck list's tab. Read only in list mode. */
  zone: Zone;
  /** The task the editor is open on. */
  edit: TaskId | null;
  /** The project the **Project dialog** is open on. */
  projectDetail: ProjectId | null;
  /** The Project dialog's tab. Read only while `projectDetail` is set. */
  projectTab: ProjectTab;
  /** The comm the comm editor is open on, over any view. */
  commDetail: string | null;
  /** Whether the new-work form is open. */
  newWork: boolean;
  /** Whether the **About box** is open, as the logo opens it. */
  about: boolean;
  /** Whether the Add project dialog is open. */
  addProject: boolean;
  /** The **Server prompt** the prompt dialog is open on, over any view. */
  prompt: string | null;
}

/** A tab of the Project dialog. */
export type ProjectTab = 'overview' | 'worktrees' | 'secrets';
const PROJECT_TABS: readonly ProjectTab[] = ['overview', 'worktrees', 'secrets'];
const DEFAULT_PROJECT_TAB: ProjectTab = 'overview';

/** A change to a location. Filters merge into the current ones. */
export type LocPatch = Partial<Omit<Loc, 'filters' | 'listFilters' | 'worktreeFilters'>> & {
  filters?: Partial<Filters>;
  listFilters?: Partial<ListFilters>;
  worktreeFilters?: Partial<WorktreeFilters>;
};

/** A **Desk mode**: how the desk draws its nodes. Each has its own path. */
export type DeskMode = 'graph' | 'kanban' | 'list';
export const DESK_MODES: readonly DeskMode[] = ['graph', 'kanban', 'list'];
export const DEFAULT_DESK_MODE: DeskMode = 'graph';

/**
 * The **Desk mode** a path with no screen redirects to: the list on a phone, else the default.
 * A loader runs before the first render, so it reads the viewport, not `useLayoutMode`.
 */
export function defaultDeskMode(): DeskMode {
  const phone =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia(NARROW_QUERY).matches;
  return phone ? 'list' : DEFAULT_DESK_MODE;
}

const DEFAULT_ZONE: Zone = 'running';
/** The `status` value for every status: an empty selection. */
const EVERY_STATUS = 'all';

/** A screen: the view a path draws, and the kind of card it opens. */
export interface Screen {
  path: string;
  view: View;
  /** The desk mode it draws. Null off the desk. */
  mode: DeskMode | null;
  card: Card['kind'] | null;
}

/** The desk screens of one mode: the mode alone, and each kind of card on it. */
const deskScreens = (mode: DeskMode): Screen[] => [
  { path: `/desk/${mode}`, view: 'desk', mode, card: null },
  { path: `/desk/${mode}/task/*`, view: 'desk', mode, card: 'task' },
  { path: `/desk/${mode}/agent/:id`, view: 'desk', mode, card: 'agent' },
  { path: `/desk/${mode}/worktree/:id`, view: 'desk', mode, card: 'worktree' },
];

/**
 * The screens, one route each: `routes.tsx` declares them, React Router matches them, and
 * `toHref` fills them. A task id can hold `/`, so the task path ends in a splat.
 */
export const SCREENS: readonly Screen[] = [
  ...DESK_MODES.flatMap(deskScreens),
  { path: '/tasks', view: 'list', mode: null, card: null },
  { path: '/comms', view: 'comms', mode: null, card: null },
  { path: '/projects', view: 'projects', mode: null, card: null },
  { path: '/needs', view: 'needs', mode: null, card: null },
];

/** The old path of the **Foreman tab**. It redirects to the desk with the tab open. */
export const FOREMAN_PATH = '/foreman';

/** The location the app opens on: the desk, with nothing open and no filter. */
export function defaultLoc(): Loc {
  return {
    view: 'desk',
    mode: DEFAULT_DESK_MODE,
    card: null,
    panel: null,
    filters: noFilters(),
    listFilters: noListFilters(),
    worktreeFilters: noWorktreeFilters(),
    zone: DEFAULT_ZONE,
    edit: null,
    projectDetail: null,
    projectTab: DEFAULT_PROJECT_TAB,
    commDetail: null,
    newWork: false,
    about: false,
    addProject: false,
    prompt: null,
  };
}

/** `loc` with `patch` laid over it. A card is on the desk, so opening one moves there. */
export function withLoc(loc: Loc, patch: LocPatch): Loc {
  const next: Loc = {
    ...loc,
    ...patch,
    filters: { ...loc.filters, ...patch.filters },
    listFilters: { ...loc.listFilters, ...patch.listFilters },
    worktreeFilters: { ...loc.worktreeFilters, ...patch.worktreeFilters },
  };
  if (patch.card) next.view = 'desk';
  if (next.view !== 'desk') next.card = null;
  return next;
}

/**
 * A segment of a path or a value of the search. `/`, `,` and `@` read better
 * left as they are: a query value may hold each one.
 */
const encode = (s: string) =>
  encodeURIComponent(s).replace(/%2F/gi, '/').replace(/%2C/gi, ',').replace(/%40/g, '@');

function panelValue(tab: PanelTab): string {
  switch (tab.kind) {
    case 'session':
      return `session/${tab.agentId}`;
    case 'document':
      // `document/<id>[@v<n>][#<fragment>]`, like a reference. An id holds neither mark.
      return (
        `document/${tab.documentId}` +
        (tab.version !== undefined ? `@v${tab.version}` : '') +
        (tab.fragment ? `#${tab.fragment}` : '')
      );
    case 'changes':
      return `changes/${tab.worktreeId}`;
    case 'devenv':
      return `devenv/${tab.worktreeId}/${tab.service}`;
    case 'docs':
      // `docs/<project>[/<path>][#<fragment>]`. A project name holds no `/`.
      return (
        `docs/${tab.project}` +
        (tab.path ? `/${tab.path}` : '') +
        (tab.fragment ? `#${tab.fragment}` : '')
      );
    case 'foreman':
      return 'foreman';
  }
}

function parsePanel(value: string | null): PanelTab | null {
  if (!value) return null;
  if (value === 'foreman') return foremanTab;
  const sep = value.indexOf('/');
  if (sep < 0) return null;
  const kind = value.slice(0, sep);
  const rest = value.slice(sep + 1);
  if (!rest) return null;
  switch (kind) {
    case 'session':
      return sessionTab(rest);
    case 'document': {
      const found = /^([^@#]+)(?:@v(\d+))?(?:#(.+))?$/.exec(rest);
      if (!found) return null;
      const [, id, version, fragment] = found;
      return documentTab(id!, {
        version: version !== undefined ? Number(version) : undefined,
        fragment,
      });
    }
    case 'changes':
      return changesTab(rest);
    case 'devenv': {
      // The service is the last segment: a service name holds no `/`.
      const at = rest.lastIndexOf('/');
      return at > 0 && at < rest.length - 1
        ? devEnvTab(rest.slice(0, at), rest.slice(at + 1))
        : null;
    }
    case 'docs': {
      const found = /^([^/#]+)(?:\/([^#]*))?(?:#(.+))?$/.exec(rest);
      if (!found) return null;
      const [, project, path, fragment] = found;
      return docsTab(project!, path ?? '', fragment);
    }
    default:
      return null;
  }
}

const sameSet = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((x) => b.includes(x));

function parseStatuses(value: string | null): TaskStatus[] {
  if (value === null) return [...OPEN_STATUSES];
  if (value === EVERY_STATUS) return [];
  const statuses = value
    .split(',')
    .filter((s): s is TaskStatus => (TASK_STATUSES as readonly string[]).includes(s));
  // An empty pick is every status, so a value that names none is the default, not that.
  return statuses.length > 0 ? statuses : [...OPEN_STATUSES];
}

function statusValue(statuses: TaskStatus[]): string | null {
  if (sameSet(statuses, OPEN_STATUSES)) return null;
  return statuses.length === 0 ? EVERY_STATUS : statuses.join(',');
}

/** A screen's path with its card id. `generatePath` encodes a param but not the splat. */
function screenPath(screen: Screen, id: string | undefined): string {
  return generatePath(screen.path, { id, '*': id?.split('/').map(encodeURIComponent).join('/') });
}

/**
 * `/desk` and the card paths from before the desk had modes, each with the path of the same
 * card in the **Desk mode** a path with no screen gets: `defaultDeskMode()`.
 */
export const oldDeskRoutes = () =>
  deskScreens(DEFAULT_DESK_MODE).map((screen, i) => ({
    path: screen.path.replace(`/${DEFAULT_DESK_MODE}`, ''),
    to: (params: Params) =>
      screenPath(
        deskScreens(defaultDeskMode())[i]!,
        screen.card === 'task' ? params['*'] : params.id,
      ),
  }));

/** The routes of the screens, each with its screen as its handle. */
export const screenRoutes = () => SCREENS.map((screen) => ({ path: screen.path, handle: screen }));

/** Whether a route handle is a screen: the route matched is one of the app's screens. */
export const isScreen = (handle: unknown): handle is Screen =>
  typeof handle === 'object' && handle !== null && 'view' in handle && 'path' in handle;

/** The location of a matched screen, its route params and the search. */
export function locAt(screen: Screen, params: Params, search: string): Loc {
  const id = screen.card === 'task' ? params['*'] : params.id;
  const q = new URLSearchParams(search);
  const agents = q.get('agents');
  const zoneValue = q.get('zone') ?? '';
  const deskValue = q.get('desk') ?? '';
  const zone = (ZONES as readonly string[]).includes(zoneValue)
    ? (zoneValue as Zone)
    : // The retired `notStarted` zone reads as to do.
      zoneValue === 'notStarted'
      ? 'todo'
      : DEFAULT_ZONE;
  const dtab = q.get('dtab') as ProjectTab | null;
  return {
    view: screen.view,
    mode:
      screen.mode ??
      ((DESK_MODES as readonly string[]).includes(deskValue)
        ? (deskValue as DeskMode)
        : DEFAULT_DESK_MODE),
    // `/desk/<mode>/task` matches the splat with nothing in it: the desk, with no card.
    card: screen.card && id ? { kind: screen.card, id } : null,
    panel: parsePanel(q.get('panel')),
    filters: {
      projects: [...new Set((q.get('project') ?? '').split(',').filter(Boolean))],
      branch: q.get('branch') || null,
      agentStatus:
        agents && agents in AGENT_STATUS_LABELS ? (agents as Filters['agentStatus']) : 'all',
      text: q.get('q') ?? '',
      comm: q.get('comm') || null,
    },
    listFilters: { statuses: parseStatuses(q.get('status')) },
    worktreeFilters: { showClosed: q.get('closed') === '1' },
    zone,
    edit: q.get('edit') || null,
    projectDetail: q.get('detail') || null,
    projectTab: dtab && PROJECT_TABS.includes(dtab) ? dtab : DEFAULT_PROJECT_TAB,
    commDetail: q.get('cdetail') || null,
    newWork: q.get('new') === '1',
    about: q.get('about') === '1',
    addProject: q.get('add') === '1',
    prompt: q.get('prompt') || null,
  };
}

/** The location a URL names, or `null` for a path the app has no screen for. */
export function parseLocation(pathname: string, search: string): Loc | null {
  const match = matchRoutes(screenRoutes(), pathname)?.at(-1);
  return match ? locAt(match.route.handle, match.params, search) : null;
}

/** The URL of a location: its path and search, every default left out. */
export function toHref(loc: Loc): string {
  const card = loc.view === 'desk' ? loc.card : null;
  const mode = loc.view === 'desk' ? loc.mode : null;
  const screen = SCREENS.find(
    (s) => s.view === loc.view && s.mode === mode && s.card === (card?.kind ?? null),
  )!;
  const path = screenPath(screen, card?.id);
  const params: [string, string | null][] = [
    ['desk', loc.view !== 'desk' && loc.mode !== DEFAULT_DESK_MODE ? loc.mode : null],
    ['panel', loc.panel && panelValue(loc.panel)],
    [
      'project',
      loc.filters.projects.length > 0 ? [...loc.filters.projects].sort().join(',') : null,
    ],
    ['branch', loc.filters.branch],
    [
      'agents',
      loc.filters.agentStatus && loc.filters.agentStatus !== 'all' ? loc.filters.agentStatus : null,
    ],
    ['status', statusValue(loc.listFilters.statuses)],
    ['q', loc.filters.text || null],
    ['comm', loc.filters.comm],
    ['zone', loc.zone !== DEFAULT_ZONE ? loc.zone : null],
    ['edit', loc.edit],
    ['detail', loc.projectDetail],
    // The tab and the table filter are the dialog's: with the dialog closed they would linger
    // in every later URL.
    ['dtab', loc.projectDetail && loc.projectTab !== DEFAULT_PROJECT_TAB ? loc.projectTab : null],
    ['closed', loc.projectDetail && loc.worktreeFilters.showClosed ? '1' : null],
    ['cdetail', loc.commDetail],
    ['new', loc.newWork ? '1' : null],
    ['about', loc.about ? '1' : null],
    ['add', loc.addProject ? '1' : null],
    ['prompt', loc.prompt],
  ];
  const search = params
    .filter((p): p is [string, string] => p[1] !== null)
    .map(([k, v]) => `${k}=${encode(v)}`)
    .join('&');
  return search ? `${path}?${search}` : path;
}

/** The node a card stands for, else `null`: a worktree's card is no node's. */
export const cardNodeId = (card: Card | null): string | null =>
  card && card.kind !== 'worktree' ? card.id : null;

/** The worktree a card stands for, else `null`. */
export const cardWorktreeId = (card: Card | null): string | null =>
  card?.kind === 'worktree' ? card.id : null;
