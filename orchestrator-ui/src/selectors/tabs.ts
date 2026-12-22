import type { TaskRow } from '../api/types';
import type { Agent, Worktree } from '../protocol/entities';
import type { WorldView } from './world';
import type { AgentId, ProjectId, TaskId, WorktreeId } from '../protocol/ids';
import { foremanOf } from './agents';
import { isLive } from './graph';
import type { PanelTab } from '../store/uiSlice';
import { worktreeName } from './worktrees';

/** The tab of one kind. */
export type TabOf<K extends PanelTab['kind']> = Extract<PanelTab, { kind: K }>;

/**
 * Add `tab`, or put it in place of the open tab with its key: a document tab
 * opened again carries its new version and fragment. Either way it is the one
 * to focus.
 */
export function openOrFocusTab(tabs: PanelTab[], tab: PanelTab): PanelTab[] {
  return tabs.some((t) => t.key === tab.key)
    ? tabs.map((t) => (t.key === tab.key ? tab : t))
    : [...tabs, tab];
}

/** The tabs and which of them is in view, as the store holds them. */
export interface TabState {
  tabs: PanelTab[];
  activeTabKey: string | null;
  /** Tab keys, most recently activated first. */
  tabRecency: string[];
  /** Each worktree group's split tab, by group key. */
  splitTabs: Record<string, string>;
}

/** `key` moved to the front of the recency list. */
export const touchTab = (recency: string[], key: string): string[] => [
  key,
  ...recency.filter((k) => k !== key),
];

/**
 * The most recently active of `keys`, else the first of them. A tab can be
 * open with no recency, when something set the tabs directly.
 */
export function mostRecentTab(keys: string[], recency: string[]): string | null {
  return recency.find((k) => keys.includes(k)) ?? keys[0] ?? null;
}

/**
 * The split tabs that still hold: a closed tab ends its group's split, and so
 * does the tab becoming active, since one tab cannot fill both halves.
 */
function keepSplits(
  splitTabs: Record<string, string>,
  open: (key: string) => boolean,
  activeTabKey: string | null,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(splitTabs).filter(([, key]) => open(key) && key !== activeTabKey),
  );
}

/**
 * Remove the tabs. If the active one goes, the most recent tab left in its
 * group takes over, else the most recent tab left anywhere. A split tab
 * takes over only when nothing else is left in its group, and its split ends.
 *
 * The group first, because the strip shows one group: a neighbour from
 * another group would switch the sidebar under the reader.
 */
export function closeTabs(
  state: TabState,
  keys: string[],
  groupOf: (tab: PanelTab) => string,
): TabState {
  const closing = new Set(keys);
  const tabs = state.tabs.filter((t) => !closing.has(t.key));
  const tabRecency = state.tabRecency.filter((k) => !closing.has(k));
  const done = (activeTabKey: string | null): TabState => ({
    tabs,
    activeTabKey,
    tabRecency,
    splitTabs: keepSplits(state.splitTabs, (k) => !closing.has(k), activeTabKey),
  });
  const active = state.tabs.find((t) => t.key === state.activeTabKey);
  if (!active || !closing.has(active.key)) return done(state.activeTabKey);
  const group = groupOf(active);
  const sameGroup = tabs.filter((t) => groupOf(t) === group).map((t) => t.key);
  const split = state.splitTabs[group];
  return done(
    mostRecentTab(
      sameGroup.filter((k) => k !== split),
      tabRecency,
    ) ??
      mostRecentTab(sameGroup, tabRecency) ??
      mostRecentTab(
        tabs.map((t) => t.key),
        tabRecency,
      ),
  );
}

/** Whether `key` is the split tab of some group. A tab belongs to one group only. */
const isSplitTab = (splitTabs: Record<string, string>, key: string): boolean =>
  Object.values(splitTabs).includes(key);

/** `key` as the active tab. A split tab that becomes active leaves its split. */
const activate = (state: TabState, key: string): TabState => ({
  ...state,
  activeTabKey: key,
  tabRecency: touchTab(state.tabRecency, key),
  splitTabs: keepSplits(state.splitTabs, () => true, key),
});

/** Open a tab, or focus it. A link to the split tab ends the split, and the tab fills the body. */
export const openTab = (state: TabState, tab: PanelTab): TabState =>
  activate({ ...state, tabs: openOrFocusTab(state.tabs, tab) }, tab.key);

/** A click on a tab in the strip. The split tab is already showing, so a click on it does nothing. */
export const activateTab = (state: TabState, key: string): TabState =>
  isSplitTab(state.splitTabs, key) ? state : activate(state, key);

/**
 * Show a worktree group: activate the most recent of its tabs, past its
 * split tab. A group left with only its split tab shows that tab alone.
 */
export function selectGroup(state: TabState, tabKeys: string[]): TabState {
  const key =
    mostRecentTab(
      tabKeys.filter((k) => !isSplitTab(state.splitTabs, k)),
      state.tabRecency,
    ) ?? mostRecentTab(tabKeys, state.tabRecency);
  return key ? activate(state, key) : state;
}

/**
 * A shift-click on a tab: show it in the right half of the body, beside the
 * active tab, or take it out of there. One split tab per group, so a second
 * replaces the first. The active tab hands over to the most recent other tab
 * of the group, as it does on a close. A group of one tab has nothing to put
 * beside it, and does not split.
 */
export function toggleSplit(
  state: TabState,
  key: string,
  groupOf: (tab: PanelTab) => string,
): TabState {
  const tab = state.tabs.find((t) => t.key === key);
  if (!tab) return state;
  const group = groupOf(tab);
  if (state.splitTabs[group] === key) {
    const splitTabs = { ...state.splitTabs };
    delete splitTabs[group];
    return { ...state, splitTabs };
  }
  const others = state.tabs.filter((t) => t.key !== key && groupOf(t) === group).map((t) => t.key);
  if (others.length === 0) return state;
  const splitTabs = { ...state.splitTabs, [group]: key };
  if (state.activeTabKey !== key) return { ...state, splitTabs };
  const activeTabKey = mostRecentTab(others, state.tabRecency)!;
  return {
    ...state,
    splitTabs,
    activeTabKey,
    tabRecency: touchTab(state.tabRecency, activeTabKey),
  };
}

export const sessionTab = (agentId: AgentId): TabOf<'session'> => ({
  key: `session:${agentId}`,
  kind: 'session',
  agentId,
});
/**
 * One document is one tab, whatever its version and fragment: the key names
 * the document alone.
 */
export const documentTab = (
  documentId: string,
  { version, fragment }: { version?: number; fragment?: string } = {},
): TabOf<'document'> => ({
  key: `document:${documentId}`,
  kind: 'document',
  documentId,
  ...(version !== undefined && { version }),
  ...(fragment && { fragment }),
});

export const changesTab = (worktreeId: WorktreeId): TabOf<'changes'> => ({
  key: `changes:${worktreeId}`,
  kind: 'changes',
  worktreeId,
});

export const devEnvTab = (worktreeId: WorktreeId, service: string): TabOf<'devenv'> => ({
  key: `devenv:${worktreeId}:${service}`,
  kind: 'devenv',
  worktreeId,
  service,
});

/**
 * The **Docs tab** of a project, on one doc. There is one per project: a move to another doc
 * replaces the doc it shows. `path` `''` is the first doc of the first section.
 */
export const docsTab = (project: ProjectId, path = '', fragment?: string): TabOf<'docs'> => ({
  key: `docs:${project}`,
  kind: 'docs',
  project,
  path,
  ...(fragment && { fragment }),
});

/** The **Foreman tab**. */
export const foremanTab: TabOf<'foreman'> = { key: 'foreman', kind: 'foreman' };

export interface TabAttribution {
  /** What `id` names: a task (or a free agent), or a worktree, which draws as its chip. */
  kind: 'task' | 'worktree';
  /**
   * What the tab is, in one string the operator can match against: the
   * task's bare notebook id, or — for an agent with no task — its own agent
   * id. The panel sidebar names the project, so the id need not.
   * The agent id is the failover task id, not a different kind of thing,
   * so a free agent's tab reads in the same slot and the same register.
   * A changes tab and a dev env tab name their worktree instead. The Foreman tab has none.
   */
  id: TaskId | AgentId | '';
  agentId: AgentId | null;
  /**
   * What the tab holds, where that is not already obvious: the document's
   * title, `changes`, or a dev env's service name. A session has none — its id alone says which session it is, and a
   * dated id is long enough that a word beside it wins no reader.
   */
  label: string;
  /** The work's own name — the task's title, or a worktree's branch. Empty for a free agent. */
  title: string;
}

/** Which task a tab belongs to, so two tabs from two agents are told apart. */
export function tabAttribution(world: WorldView, tab: PanelTab): TabAttribution {
  switch (tab.kind) {
    case 'session': {
      const agent = world.agents[tab.agentId];
      const task = taskForTab(world, tab);
      return {
        kind: 'task',
        id: task?.notebookId || agent?.taskId || tab.agentId,
        agentId: tab.agentId,
        label: '',
        title: task?.title ?? '',
      };
    }
    case 'document': {
      const doc = world.documents[tab.documentId];
      const task = taskForTab(world, tab);
      return {
        kind: 'task',
        // `tab.documentId` is the last resort, as `tab.agentId` is for a
        // session: a tab the world can tell nothing about still names itself.
        id: task?.notebookId || doc?.taskId || doc?.agentId || tab.documentId,
        agentId: doc?.agentId ?? null,
        // `||`, not `??`: a document's title is agent-authored, so an empty
        // one is possible, and a label-less document tab reads as a session.
        label: doc?.title || 'Document',
        title: task?.title ?? '',
      };
    }
    case 'changes': {
      // By id, not nato: every project has a delta. See docs/dev/orchestrator-ui.md.
      const worktree = world.worktrees[tab.worktreeId];
      return {
        kind: 'worktree',
        id: tab.worktreeId,
        agentId: null,
        label: 'changes',
        title: worktree?.branch ?? '',
      };
    }
    case 'devenv':
      return {
        kind: 'worktree',
        id: tab.worktreeId,
        agentId: null,
        label: tab.service,
        title: world.worktrees[tab.worktreeId]?.branch ?? '',
      };
    case 'docs':
      return {
        kind: 'worktree',
        id: mainWorktree(world, tab.project)?.id ?? '',
        agentId: null,
        // The world holds one `_main` row: the other projects' Docs tabs have no chip.
        label: world.projects[tab.project]?.name ?? tab.project,
        title: 'Docs',
      };
    case 'foreman':
      return {
        kind: 'task',
        id: '',
        agentId: foremanOf(world.agents)?.id ?? null,
        label: 'Foreman',
        title: '',
      };
  }
}

/**
 * The task a tab belongs to, resolved once for every reader.
 *
 * A document can outlive its task. Its task then falls back to its agent's,
 * so a tab never names one task and colours another. `tabAttribution` and
 * `focusedTaskId` share this rather than each holding the chain: two copies
 * would let the canvas focus a different task than the tab names.
 */
function taskForTab(world: WorldView, tab: PanelTab): TaskRow | undefined {
  switch (tab.kind) {
    case 'session':
      return world.tasks[world.agents[tab.agentId]?.taskId ?? ''];
    case 'document': {
      const doc = world.documents[tab.documentId];
      const agent = world.agents[doc?.agentId ?? ''];
      return world.tasks[doc?.taskId ?? ''] ?? world.tasks[agent?.taskId ?? ''];
    }
    case 'changes':
    case 'devenv':
    case 'docs':
    case 'foreman':
      return undefined;
  }
}

/**
 * The task a tab points at, for `data-focused` on the canvas.
 *
 * It reads the task explicitly rather than the attribution's `id`, which
 * fails over to an agent id: a free agent's tab focuses no node.
 */
export function focusedTaskId(
  world: WorldView,
  tabs: PanelTab[],
  activeTabKey: string | null,
): TaskId | null {
  const tab = tabs.find((t) => t.key === activeTabKey);
  return tab ? (taskForTab(world, tab)?.id ?? null) : null;
}

/**
 * The agent a document belongs to: its own, else the top-level agent that
 * runs its task. A document can outlive the agent that wrote it.
 *
 * A task relaunched elsewhere leaves its exited agent in the world, so a
 * live agent wins over an exited one: the document goes where the work is.
 */
function agentForDocument(world: WorldView, documentId: string): Agent | undefined {
  const doc = world.documents[documentId];
  if (!doc) return undefined;
  const own = world.agents[doc.agentId];
  if (own) return own;
  if (!doc.taskId) return undefined;
  return Object.values(world.agents)
    .filter((a) => !a.parent && a.taskId === doc.taskId)
    .sort((a, b) => Number(isLive(b)) - Number(isLive(a)) || a.id.localeCompare(b.id))[0];
}

function agentForTab(world: WorldView, tab: PanelTab): Agent | undefined {
  switch (tab.kind) {
    case 'session':
      return world.agents[tab.agentId];
    case 'document':
      return agentForDocument(world, tab.documentId);
    case 'foreman':
      return foremanOf(world.agents);
    case 'changes':
    case 'devenv':
    case 'docs':
      return undefined;
  }
}

/**
 * The id of the graph node a session or document tab belongs to: its task, else the top-level
 * agent that wrote it, as a free agent's node is the agent. A subagent's tab goes to its parent's
 * node, because a subagent has no node.
 */
export function tabNodeId(world: WorldView, tab: PanelTab): string | undefined {
  const task = taskForTab(world, tab);
  if (task) return task.id;
  let agent = agentForTab(world, tab);
  while (agent?.parent) agent = world.agents[agent.parent];
  return agent?.id;
}

/** A project's `_main`, when the world holds it. */
const mainWorktree = (world: WorldView, project: ProjectId): Worktree | undefined =>
  Object.values(world.worktrees).find((w) => w.project === project && w.nato === '_main');

/**
 * The worktree a tab belongs to: a changes or dev env tab's own, a Docs tab's project's `_main`,
 * else the one its agent runs in. `undefined` when the world cannot place it.
 */
export function worktreeForTab(world: WorldView, tab: PanelTab): Worktree | undefined {
  if (tab.kind === 'changes' || tab.kind === 'devenv') return world.worktrees[tab.worktreeId];
  if (tab.kind === 'docs') return mainWorktree(world, tab.project);
  return world.worktrees[agentForTab(world, tab)?.worktreeId ?? ''];
}

/**
 * Where a tab sits in the sidebar: its worktree, its project, and the key of
 * its group — the worktree id, else `none:<project>`. The one place a tab is
 * placed, so the sidebar's groups and the close rule cannot disagree.
 */
function placeTab(
  world: WorldView,
  tab: PanelTab,
): { key: string; worktree: Worktree | null; project: ProjectId } {
  // The foreman works in no project: its tab is in the "no worktree" group of no project.
  if (tab.kind === 'foreman') return { key: 'none:', worktree: null, project: '' };
  const worktree = worktreeForTab(world, tab) ?? null;
  const project =
    worktree?.project ||
    (tab.kind === 'docs' ? tab.project : '') ||
    agentForTab(world, tab)?.project ||
    taskForTab(world, tab)?.project ||
    '';
  return { key: worktree?.id ?? `none:${project}`, worktree, project };
}

/** The key of a tab's worktree group. */
export const groupKeyOf = (world: WorldView, tab: PanelTab): string => placeTab(world, tab).key;

/** The open tabs of one worktree: see CONTEXT.md, "Worktree group". */
export interface TabGroup {
  key: string;
  /** `null` for the tabs of a project that no worktree holds. */
  worktree: Worktree | null;
  label: string;
  tabs: PanelTab[];
}

/** One project's worktree groups. `project` is `''` for the tabs of no project. */
export interface ProjectGroup {
  project: ProjectId;
  label: string;
  worktrees: TabGroup[];
}

/** `_main` first, then by nato; the tabs of no worktree last. */
const worktreeRank = (g: TabGroup): [number, string] =>
  !g.worktree ? [2, ''] : g.worktree.nato === '_main' ? [0, ''] : [1, g.worktree.nato];

/** The group that holds the **Foreman tab** comes first in the panel, and the tab first in it. */
const holdsForeman = (tabs: PanelTab[]): boolean => tabs.some((t) => t.kind === 'foreman');

/**
 * The open tabs, grouped by project and then by worktree, for the sidebar.
 *
 * The order depends on names only, never on the order the tabs opened or the
 * world arrived in, so a row does not move when a tab opens. The exception is the
 * **Foreman tab**: it is first in the panel. `ownPrefix` is this server's **Id prefix**, as
 * `worktreeName` reads it.
 */
export function groupTabs(world: WorldView, tabs: PanelTab[], ownPrefix = ''): ProjectGroup[] {
  const projects = new Map<ProjectId, Map<string, TabGroup>>();
  for (const tab of tabs) {
    const { key, worktree, project } = placeTab(world, tab);
    const groups = projects.get(project) ?? new Map<string, TabGroup>();
    projects.set(project, groups);
    const group = groups.get(key) ?? {
      key,
      worktree,
      label: worktree ? worktreeName(worktree, ownPrefix) : 'no worktree',
      tabs: [],
    };
    groups.set(key, group);
    if (tab.kind === 'foreman') group.tabs.unshift(tab);
    else group.tabs.push(tab);
  }
  const foremanFirst = (tabs: PanelTab[]) => Number(!holdsForeman(tabs));
  return [...projects]
    .map(([project, groups]) => ({
      project,
      label: project ? (world.projects[project]?.name ?? project) : 'Other',
      worktrees: [...groups.values()].sort((a, b) => {
        const [ra, na] = worktreeRank(a);
        const [rb, nb] = worktreeRank(b);
        return ra - rb || na.localeCompare(nb) || a.label.localeCompare(b.label);
      }),
    }))
    .sort(
      (a, b) =>
        foremanFirst(a.worktrees.flatMap((g) => g.tabs)) -
          foremanFirst(b.worktrees.flatMap((g) => g.tabs)) ||
        Number(!a.project) - Number(!b.project) ||
        a.label.localeCompare(b.label),
    );
}

/** A node on the desk, as its tabs are found: see `nodeTabKeys`. */
export interface TabNode {
  agentId?: AgentId;
  /** The node's task. Without it, the agent's task stands in. */
  taskId?: TaskId;
  /** The worktree the Dismiss ends, if any. */
  worktreeId?: WorktreeId;
}

/**
 * The open tabs that a node's **Dismiss** or **Off desk** closes: see docs/dev/orchestrator-ui.md.
 *
 * A session tab is the node's when its agent is the node's agent, any agent of
 * the node's task (an earlier session), or a subagent of one of those. A
 * document tab is the node's when its document belongs to the task or to one of
 * those agents. With `worktreeId`, every tab of that worktree's group closes too.
 */
export function nodeTabKeys(world: WorldView, tabs: PanelTab[], node: TabNode): string[] {
  const taskId = node.taskId ?? world.agents[node.agentId ?? '']?.taskId;
  const direct = (id: AgentId): boolean =>
    id === node.agentId || (!!taskId && world.agents[id]?.taskId === taskId);
  const ownAgent = (id: AgentId): boolean => {
    const parent = world.agents[id]?.parent;
    return direct(id) || (!!parent && direct(parent));
  };
  const owns = (tab: PanelTab): boolean => {
    switch (tab.kind) {
      case 'session':
        return ownAgent(tab.agentId);
      case 'document': {
        const doc = world.documents[tab.documentId];
        return !!doc && ((!!taskId && doc.taskId === taskId) || ownAgent(doc.agentId));
      }
      case 'changes':
      case 'devenv':
      case 'docs':
      case 'foreman':
        return false;
    }
  };
  return tabs
    .filter(
      (t) => owns(t) || (node.worktreeId !== undefined && groupKeyOf(world, t) === node.worktreeId),
    )
    .map((t) => t.key);
}
