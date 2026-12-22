import type { WorldView } from '../selectors/world';
import { nodeDocuments } from '../selectors/documents';
import { nodeWorktree, type GraphNode } from '../selectors/graph';
import { changesTab, documentTab, sessionTab } from '../selectors/tabs';
import type { PanelTab } from '../store/uiSlice';
import type { IconName } from '../ui/icons';

/** A panel tab the narrow layout has a screen for. */
export type ScreenTab = Exclude<PanelTab, { kind: 'devenv' }>;

/** One tab of the **Node tabs** row. */
export interface NodeTab {
  key: string;
  label: string;
  icon: IconName;
  /** The panel tab it opens; `null` for Task, the node's detail. */
  tab: ScreenTab | null;
  /** The worktree's dirty files, on Changes. */
  count?: number;
}

/**
 * The **Node tabs** of a node's screens: the detail (Task, or Agent for a free agent), Session
 * (with an agent), Plan (the task's plan document), Changes (with an open worktree), then `open`
 * when it is none of them.
 */
export function nodeTabs(world: WorldView, node: GraphNode, open: ScreenTab | null): NodeTab[] {
  const { task, agent } = node;
  const where = nodeWorktree(world, node);
  const plan = nodeDocuments(world, task?.id ?? null, agent?.id ?? null).find(
    (d) => !d.linked && d.doc.kind === 'plan',
  );
  const tabs: NodeTab[] = [
    { key: 'task', label: task ? 'Task' : 'Agent', icon: 'list', tab: null },
    ...(agent ? [screenTab(sessionTab(agent.id), 'Session', 'session')] : []),
    ...(plan ? [screenTab(documentTab(plan.doc.id), 'Plan', 'doc')] : []),
    ...(where && !where.isClosed
      ? [{ ...screenTab(changesTab(where.id), 'Changes', 'changes'), count: where.dirtyFiles }]
      : []),
  ];
  if (open && !tabs.some((t) => t.key === open.key)) tabs.push(openTab(world, open));
  return tabs;
}

const screenTab = (tab: ScreenTab, label: string, icon: IconName): NodeTab => ({
  key: tab.key,
  label,
  icon,
  tab,
});

/** A tab the row does not name, as it reads at the end of the row. */
function openTab(world: WorldView, tab: ScreenTab): NodeTab {
  switch (tab.kind) {
    case 'document':
      return screenTab(tab, world.documents[tab.documentId]?.title || 'Document', 'doc');
    case 'session':
      return screenTab(tab, 'Session', 'session');
    case 'changes':
      return screenTab(tab, 'Changes', 'changes');
    case 'docs':
      return screenTab(tab, 'Docs', 'file');
    case 'foreman':
      return screenTab(tab, 'Chat', 'comment');
  }
}
