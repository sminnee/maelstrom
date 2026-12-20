import type { NewWorkSeed } from '../store/uiSlice';
/**
 * Which agents the Desk shows. `planned` is a task that has not launched one.
 * `has-pr` is a task with a Registered PR: the cards that draw a PR chip.
 */
export type AgentStatusFilter =
  'all' | 'working' | 'idle' | 'working-idle' | 'terminated' | 'planned' | 'has-pr';

/** What the Agent state filter calls each status. */
export const AGENT_STATUS_LABELS: Record<AgentStatusFilter, string> = {
  all: 'All',
  working: 'Working',
  idle: 'Idle',
  'working-idle': 'Working + Idle',
  terminated: 'Terminated',
  planned: 'Planned',
  'has-pr': 'Has PR',
};

export interface Filters {
  /** The picked projects. None picked is every project. */
  projects: string[];
  /** A branch key, `<project>/<branch>`: two projects may share a branch name. */
  branch: string | null;
  agentStatus?: AgentStatusFilter;
  /** The Search text. The Desk and Tasks share it. */
  text: string;
  /** A comm id: only the tasks linked to it. The Desk and Tasks share it. */
  comm: string | null;
}

export const branchKey = (project: string, branch: string) => `${project}/${branch}`;

/**
 * A branch key split back into its project and branch. It splits at the first `/`: a project
 * name has none, a branch name can.
 */
export function splitBranchKey(key: string): { project: string; branch: string } {
  const [project = '', ...rest] = key.split('/');
  return { project, branch: rest.join('/') };
}

/** Whether the Project filter keeps `project`. An empty pick keeps all. */
export const allowsProject = (filters: Pick<Filters, 'projects'>, project: string) =>
  filters.projects.length === 0 || filters.projects.includes(project);

/** The picked project when the pick is exactly one, else `null`. */
export const onlyProject = (filters: Pick<Filters, 'projects'>): string | null =>
  filters.projects.length === 1 ? (filters.projects[0] ?? null) : null;

/**
 * The filter patch a new Project pick gives. The Branch filter names one project's work, so it
 * drops when its project leaves a pick that is not empty.
 */
export function projectsPicked(filters: Filters, projects: string[]): Partial<Filters> {
  const keepsBranch =
    filters.branch !== null && allowsProject({ projects }, splitBranchKey(filters.branch).project);
  return keepsBranch ? { projects } : { projects, branch: null };
}

/**
 * The new-work seed the filters in force give, or `null` when they name no single project, no
 * branch and no comm.
 */
export function filterSeed(filters: Filters): Extract<NewWorkSeed, { kind: 'filters' }> | null {
  const project = onlyProject(filters);
  if (!project && !filters.branch && !filters.comm) return null;
  const fromBranch = filters.branch ? splitBranchKey(filters.branch) : { project: '', branch: '' };
  return {
    kind: 'filters',
    project: project ?? fromBranch.project,
    branch: fromBranch.branch,
    comms: filters.comm ? [filters.comm] : [],
  };
}

export function noFilters(): Filters {
  return { projects: [], branch: null, agentStatus: 'all', text: '', comm: null };
}

/**
 * Whether a deck row or card names its node's project. The deck has no lane
 * to name it, so it does unless the project filter names exactly one.
 */
export const showsProject = (filters: Filters) => onlyProject(filters) === null;

/** The Search text as it matches: trimmed, lower case. Empty means no search. */
const needleOf = (filters: Filters) => filters.text.trim().toLowerCase();

/** Whether the Search, as it matches, is `text`. */
export const searchIs = (filters: Filters, text: string) =>
  needleOf(filters) === text.toLowerCase();

/** Whether a Search is in force. */
export const searching = (filters: Filters) => needleOf(filters) !== '';

/** Whether one of `fields` holds the Search text, whatever its case. No search matches all. */
export function matchesText(fields: string[], filters: Filters): boolean {
  const needle = needleOf(filters);
  return !needle || fields.some((field) => field.toLowerCase().includes(needle));
}
