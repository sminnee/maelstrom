import type { View } from '../store/uiSlice';
import type { Filters } from './filters';
import { branchKey, noFilters, onlyProject } from './filters';
import { deriveGraph } from './graph';
import type { WorldView } from './world';

export interface BranchOption {
  key: string;
  label: string;
}

/** A project and a branch some view draws work for. The branch is `''` when there is none. */
interface Origin {
  project: string;
  branch: string;
}

/** The view whose filters `view` holds: Needs you lists the desk's nodes, so it holds the Desk's. */
export const filterView = (view: View): Exclude<View, 'needs'> =>
  view === 'needs' ? 'desk' : view;

/** What each view draws, as the projects and branches the filters can match. */
function originsOf(world: WorldView, view: Exclude<View, 'needs'>): Origin[] {
  switch (view) {
    case 'desk': {
      // The graph decides what the Desk draws, so the options cannot disagree
      // with it. The agent status filter does not narrow them.
      const graph = deriveGraph(world, { filters: noFilters() });
      const nodes = graph.nodes.map((node) => ({
        project: node.groupId,
        // A free agent's branch is its worktree's, as the branch filter reads it.
        branch: node.task ? node.task.branch : (node.worktree?.branch ?? ''),
      }));
      // A lane can hold only empty worktrees. A branch filter hides those, so
      // the lane gives its project and no branch.
      const lanes = graph.groups.map((group) => ({ project: group.id, branch: '' }));
      return [...nodes, ...lanes];
    }
    case 'list':
      return Object.values(world.tasks).map((t) => ({ project: t.project, branch: t.branch }));
    case 'comms':
      // A comm belongs to no project.
      return [];
    case 'projects':
      // The view lists every project, filtered or not.
      return [];
  }
}

/**
 * The choices the filter bar offers: the projects and branches of the views on
 * screen. A selected value stays offered, so a view switch keeps the filter.
 * A selected branch drops out once no view in the world names it, so the bar
 * can clear it. A selected project has no such check: it stays until the user
 * changes it.
 */
export function filterOptions(
  world: WorldView,
  filters: Pick<Filters, 'projects' | 'branch'>,
  views: readonly View[],
): { projects: string[]; branches: BranchOption[] } {
  const origins = new Map<View, Origin[]>();
  const of = (view: View) => {
    let held = origins.get(view);
    if (!held) origins.set(view, (held = originsOf(world, filterView(view))));
    return held;
  };
  const keyOf = (o: Origin) => (o.branch ? branchKey(o.project, o.branch) : '');

  const shown = views.flatMap(of);
  const projects = new Set(shown.map((o) => o.project).filter(Boolean));
  for (const project of filters.projects) projects.add(project);
  const branches = new Set(shown.map(keyOf).filter(Boolean));
  const kept = filters.branch;
  // Only the Desk and Tasks name branches.
  if (
    kept &&
    !branches.has(kept) &&
    (['desk', 'list'] as const).flatMap(of).some((o) => keyOf(o) === kept)
  ) {
    branches.add(kept);
  }

  const prefixes = filters.projects.map((project) => `${project}/`);
  const only = onlyProject(filters);
  const prefix = only ? `${only}/` : null;
  const options = [...branches]
    .filter((key) => prefixes.length === 0 || prefixes.some((p) => key.startsWith(p)))
    // The label drops the project while one project is picked.
    .map((key) => ({ key, label: prefix ? key.slice(prefix.length) : key }));
  return {
    projects: [...projects].sort(),
    branches: options.sort((a, b) => a.key.localeCompare(b.key)),
  };
}
