import type { ReactNode } from 'react';
import { useClient } from '../api/client';
import { useSetStatus } from '../api/tasks';
import { useWorld } from '../api/useWorld';
import { useEditor } from '../nav/useOverlays';
import { cardPr } from '../selectors/cardPr';
import { nodeDocuments } from '../selectors/documents';
import type { GraphNode } from '../selectors/graph';
import { isLive, nodeWorktree } from '../selectors/graph';
import { changesTab, devEnvTab, documentTab, sessionTab, type TabOf } from '../selectors/tabs';
import { useEndOfWork } from '../session/useEndOfWork';
import { START, useLaunchOptions } from '../session/useLaunchOptions';
import { useResumeOptions } from '../session/useResumeOptions';
import { useOpenPanelTab } from '../shell/useOpenPanelTab';
import type { IconName } from '../ui/Icon';
import type { MenuItem } from '../ui/Menu';
import type { SplitOption } from '../ui/SplitButton';
import { useWorktreeMenuParts } from '../worktrees/useWorktreeMenuParts';
import { nodeToolFacts, type ToolFacts, type ToolId } from './stageTools';

/** The icon and the words of each tool that has fixed words. `short` is the tool as a link. */
export const TOOL_WORDS: Partial<
  Record<ToolId, { icon: IconName; label: string; short?: string }>
> = {
  edit: { icon: 'edit', label: 'Edit' },
  'open-session': { icon: 'session', label: 'Open the session', short: 'Session' },
  changes: { icon: 'changes', label: 'Changes' },
  'review-plan': { icon: 'doc', label: 'Review the plan' },
  review: { icon: 'doc', label: 'Review' },
  answer: { icon: 'comment', label: 'Answer' },
  reply: { icon: 'comment', label: 'Reply' },
};

/** Each tool that opens a panel tab: the Task bar leaves out the one whose tab is in view. */
export const TAB_TOOLS: readonly ToolId[] = [
  'open-session',
  'answer',
  'changes',
  'review',
  'review-plan',
  'dev-env',
];

/** A tool that opens a panel tab. */
export type LinkTab = TabOf<'session' | 'document' | 'changes'>;

/** What the default action of a first tool does: open a tab, or run a command. */
export type FirstAction =
  | { icon: IconName; label: string; tab: LinkTab }
  | {
      icon: IconName;
      label: string;
      run: () => Promise<unknown>;
      processing?: string;
      confirm?: { question: string; confirm: ReactNode };
    };

/**
 * The hooks that the **Stage tools** of a node act through: launch, resume, the end of work,
 * the worktree's menu parts, the documents and the task dialog. A view mounts it only where a
 * tool can draw, since each node on the desk would otherwise run them all.
 */
export function useToolActions(node: GraphNode, onDone?: () => void) {
  const { world } = useWorld();
  const { data: client } = useClient();
  const { task, agent } = node;
  const where = nodeWorktree(world, node);
  const open = where && !where.isClosed ? where : undefined;
  const pr = cardPr(node, where);
  const docs = nodeDocuments(world, task?.id ?? null, agent?.id ?? null);
  const setStatus = useSetStatus();
  const { open: editor } = useEditor();
  const openTab = useOpenPanelTab();
  const launch = useLaunchOptions(task?.actionable ? task : undefined, { words: START });
  const resume = useResumeOptions(agent && !isLive(agent) ? agent : undefined);
  const endOfWork = useEndOfWork({ agent, taskId: task?.id, where, onTakenOffDesk: onDone });
  const parts = useWorktreeMenuParts(where);
  const facts: ToolFacts = nodeToolFacts(world, client, node);

  const session = agent ? sessionTab(agent.id) : null;
  const documentId = node.attention.find((a) => a.documentId)?.documentId;
  const reviewTab: LinkTab | null = documentId ? documentTab(documentId) : session;
  /** The tab a tool opens, when it opens one. */
  const tabOf = (tool: ToolId): LinkTab | null => {
    if (tool === 'open-session' || tool === 'answer') return session;
    if (tool === 'changes') return open ? changesTab(open.id) : null;
    if (tool === 'review' || tool === 'review-plan') return reviewTab;
    return null;
  };
  /** The running service the Dev env link opens. */
  const service = (open?.env?.services ?? []).find((s) => s.running && s.url);
  /** The key of each tab that a tool opens, the dev env's too. */
  const tabKey = (tool: ToolId): string | null =>
    tool === 'dev-env'
      ? open && service
        ? devEnvTab(open.id, service.name).key
        : null
      : (tabOf(tool)?.key ?? null);
  const editTask = () => {
    if (task) editor(task.id, { editing: true });
  };
  const status = (to: Parameters<typeof setStatus.mutateAsync>[0]['status']) =>
    task ? setStatus.mutateAsync({ taskId: task.id, status: to }) : Promise.resolve();

  const defaultOf = (options: SplitOption[]) => options.find((o) => o.isDefault) ?? options[0];
  const ofOption = (
    icon: IconName,
    o: SplitOption | undefined,
    label?: string,
  ): FirstAction | null =>
    o
      ? {
          icon,
          label: label ?? o.buttonLabel ?? o.label,
          run: o.run,
          confirm: o.confirm && {
            question: o.confirm.question,
            confirm: String(o.confirm.confirm),
          },
        }
      : null;
  const ofItem = (item: MenuItem | undefined): FirstAction | null =>
    item?.onSelect && !item.disabled
      ? {
          icon: item.icon ?? 'merge',
          // "Merge PR #9" is the menu's word. The PR chip beside it names the number.
          label: item.label.startsWith('Merge') ? 'Merge' : item.label,
          run: async () => item.onSelect?.(),
          processing: item.processing,
          confirm: item.confirm,
        }
      : null;

  /** The default action of a first tool: what a collapsed node's action runs. */
  const firstAction = (tool: ToolId): FirstAction | null => {
    const words = TOOL_WORDS[tool];
    const tab = tool === 'reply' ? session : tabOf(tool);
    if (tab && words) return { icon: words.icon, label: words.label, tab };
    switch (tool) {
      case 'start':
        return ofOption('play', defaultOf(launch));
      case 'resume':
        return ofOption('play', defaultOf(resume));
      case 'merge':
        return ofItem(parts.merge[0]);
      case 'dismiss':
        return ofOption('close', defaultOf(endOfWork), 'Dismiss');
      case 'edit':
        return task ? { icon: 'edit', label: 'Edit', run: async () => editTask() } : null;
      default:
        return null;
    }
  };

  return {
    task,
    agent,
    where,
    open,
    pr,
    docs,
    facts,
    launch,
    resume,
    endOfWork,
    parts,
    session,
    service,
    tabOf,
    tabKey,
    editTask,
    status,
    openTab,
    firstAction,
  };
}
