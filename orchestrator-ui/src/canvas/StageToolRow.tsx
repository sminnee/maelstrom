import type { ReactNode } from 'react';
import { useClient } from '../api/client';
import { useSetStatus } from '../api/tasks';
import { useWorld } from '../api/useWorld';
import { useEditor } from '../nav/useOverlays';
import { driftFixLabel } from '../protocol/progress';
import { cardPr } from '../selectors/cardPr';
import { documentLabel, nodeDocuments } from '../selectors/documents';
import type { GraphNode } from '../selectors/graph';
import { isLive, nodeWorktree } from '../selectors/graph';
import { changesTab, devEnvTab, documentTab, sessionTab, type TabOf } from '../selectors/tabs';
import { canClose } from '../selectors/worktrees';
import { menuItemOf, TERMINATE, useEndOfWork } from '../session/useEndOfWork';
import { START, useLaunchOptions } from '../session/useLaunchOptions';
import { useResumeOptions } from '../session/useResumeOptions';
import { PanelLink } from '../shell/PanelLink';
import { useOpenPanelTab } from '../shell/useOpenPanelTab';
import { AppButton } from '../ui/AppButton';
import { Icon, type IconName } from '../ui/Icon';
import { Menu, type MenuGroup, type MenuItem } from '../ui/Menu';
import { SplitButton } from '../ui/SplitButton';
import { AutoMergeControl } from '../worktrees/AutoMergeControl';
import { MergeControl } from '../worktrees/MergeControl';
import { autoMergeApplies, canCmux, useWorktreeMenuParts } from '../worktrees/useWorktreeMenuParts';
import type { NodeLook } from './nodeLook';
import { stageTools, type MenuHeading, type ToolId } from './stageTools';
import styles from './StageToolRow.module.css';

/** The icon and the words of each tool that has fixed words. `short` is the tool as a link. */
const TOOLS: Partial<Record<ToolId, { icon: IconName; label: string; short?: string }>> = {
  edit: { icon: 'edit', label: 'Edit' },
  'open-session': { icon: 'session', label: 'Open the session', short: 'Session' },
  changes: { icon: 'changes', label: 'Changes' },
  'review-plan': { icon: 'doc', label: 'Review the plan' },
  review: { icon: 'doc', label: 'Review' },
  answer: { icon: 'comment', label: 'Answer' },
};

/** The groups of the right column of the menu: what changes the work, and what ends it. */
const RIGHT: readonly MenuHeading[] = ['Branch', 'Task', 'End the work'];

export interface StageToolRowProps {
  node: GraphNode;
  look: NodeLook;
  /** `first` draws the first tool alone, and only when the node waits on the user. */
  show: 'first' | 'row';
  /** `primary` on the one attention item of a view that has the primary button. */
  firstVariant: 'primary' | 'ink';
  /** Called when Dismiss has taken the node off the desk. */
  onDone: () => void;
}

/**
 * The **Stage tools** of a node: the first tool as a button, the tools beside it as quiet
 * actions and links, and each other tool in a menu. It reads the worktree, the PR and the
 * documents of the node itself, so each view passes a node only.
 */
export function StageToolRow({ node, look, show, firstVariant, onDone }: StageToolRowProps) {
  const { world } = useWorld();
  const { data: client } = useClient();
  const { task, agent } = node;
  const where = nodeWorktree(world, node);
  const open = where && !where.isClosed ? where : undefined;
  const pr = cardPr(node, where);
  const docs = nodeDocuments(world, task?.id ?? null, agent?.id ?? null);
  const setStatus = useSetStatus();
  const { open: editTask } = useEditor();
  const openTab = useOpenPanelTab();
  const launch = useLaunchOptions(task?.actionable ? task : undefined, { words: START });
  const resume = useResumeOptions(agent && !isLive(agent) ? agent : undefined);
  const endOfWork = useEndOfWork({ agent, taskId: task?.id, where, onTakenOffDesk: onDone });
  const parts = useWorktreeMenuParts(where);

  const tools = stageTools(node, look, {
    hasPr: !!pr,
    hasWorktree: !!open,
    hasAgent: !!agent,
    liveAgent: isLive(agent),
    prReady: open?.mergeRequest
      ? open.mergeRequest.status === 'passed'
      : pr?.state === 'ready' && !pr.draft,
    canMerge: parts.merge.length > 0,
    autoMergeAllowed: autoMergeApplies(open),
    hasDocuments: docs.length > 0,
    canCmux: !!open && canCmux(client),
  });

  const status = (to: Parameters<typeof setStatus.mutateAsync>[0]['status']) =>
    task ? setStatus.mutateAsync({ taskId: task.id, status: to }) : Promise.resolve();
  type LinkTab = TabOf<'session' | 'document' | 'changes'>;
  const session = agent ? sessionTab(agent.id) : null;
  const reviewTab: LinkTab | null = (() => {
    const documentId = node.attention.find((a) => a.documentId)?.documentId;
    return documentId ? documentTab(documentId) : session;
  })();
  const tabOf = (tool: ToolId): LinkTab | null => {
    if (tool === 'open-session' || tool === 'answer') return session;
    if (tool === 'changes') return open ? changesTab(open.id) : null;
    if (tool === 'review' || tool === 'review-plan') return reviewTab;
    return null;
  };
  const service = (open?.env?.services ?? []).find((s) => s.running && s.url);
  const envStopped = (open?.env?.state ?? 'stopped') === 'stopped';
  const startEnv = parts.envStart[0];
  const prLink = (className: string) =>
    pr?.url ? (
      <a key="pr" className={className} href={pr.url} target="_blank" rel="noreferrer">
        <Icon name="pr" />
        PR {pr.number}
      </a>
    ) : null;

  const leadClass = `${styles.lead} ${firstVariant === 'primary' ? styles.leadPrimary : ''}`;
  const firstTool = ((): ReactNode => {
    const { first } = tools;
    if (!first) return null;
    const tab = tabOf(first);
    if (tab)
      return (
        <PanelLink tab={tab} className={leadClass} icon={false}>
          <Icon name={TOOLS[first]!.icon} />
          {TOOLS[first]!.label}
        </PanelLink>
      );
    switch (first) {
      case 'start':
        return launch.length > 0 ? (
          <SplitButton variant={firstVariant} menuLabel="Start on another host" options={launch} />
        ) : null;
      case 'resume':
        return resume.length > 0 ? (
          <SplitButton variant={firstVariant} menuLabel="More resume actions" options={resume} />
        ) : null;
      case 'merge':
        return open ? <MergeControl worktree={open} /> : null;
      case 'dismiss':
        return endOfWork.length > 0 ? (
          <SplitButton
            variant={firstVariant}
            menuLabel="More ways to end the work"
            options={endOfWork}
          />
        ) : null;
      case 'edit':
        return task ? (
          <AppButton
            variant={firstVariant}
            icon={<Icon name="edit" />}
            onClick={() => editTask(task.id, { editing: true })}
          >
            Edit
          </AppButton>
        ) : null;
      // The reply field of the card is the first tool of an unanswered agent.
      default:
        return null;
    }
  })();

  if (show === 'first') return tools.waitsOnUser ? firstTool : null;

  const besideTool = (tool: ToolId): ReactNode => {
    const tab = tabOf(tool);
    if (tab) {
      const words = TOOLS[tool]!;
      return (
        <PanelLink
          key={tool}
          tab={tab}
          className={styles.beside}
          icon={false}
          // The short word is the link. Its name stays the full label of the tool.
          aria-label={words.short ? words.label : undefined}
        >
          <Icon name={words.icon} />
          {words.short ?? words.label}
        </PanelLink>
      );
    }
    switch (tool) {
      case 'pr':
        return prLink(styles.beside!);
      case 'edit':
        return task ? (
          <AppButton
            key={tool}
            variant="quiet"
            icon={<Icon name="edit" />}
            onClick={() => editTask(task.id, { editing: true })}
          >
            Edit
          </AppButton>
        ) : null;
      case 'dev-env':
        if (!open) return null;
        if (service)
          return (
            <PanelLink
              key={tool}
              tab={devEnvTab(open.id, service.name)}
              external={service.url}
              className={styles.beside}
              icon={false}
            >
              <Icon name="external" />
              Dev env
            </PanelLink>
          );
        return envStopped && startEnv ? (
          <AppButton
            key={tool}
            variant="quiet"
            icon={<Icon name="play" />}
            processingChildren="Starting…"
            onClick={() => startEnv.onSelect?.()}
          >
            Start the env
          </AppButton>
        ) : null;
      case 'documents':
        return (
          <Menu
            key={tool}
            label="Documents"
            triggerClassName={styles.beside}
            text={
              <>
                <Icon name="doc" />
                Documents
              </>
            }
            groups={[{ items: documentItems }]}
          />
        );
      case 'auto-merge':
        return open ? <AutoMergeControl key={tool} worktree={open} /> : null;
      default:
        return null;
    }
  };

  const documentItems: MenuItem[] = docs.map((d) => ({
    label: documentLabel(d),
    icon: 'doc',
    onSelect: () => openTab(documentTab(d.doc.id, { fragment: d.fragment })),
  }));
  const byDefault = endOfWork.find((o) => o.isDefault);
  const named = new Set<ToolId>([tools.first, ...tools.beside].filter((t) => t !== null));
  /** The menu items of one tool. A tool with nothing to act on gives none. */
  const menuItems = (tool: ToolId): MenuItem[] => {
    switch (tool) {
      case 'open-session':
        return session
          ? [{ label: 'Session', icon: 'session', onSelect: () => openTab(session) }]
          : [];
      case 'changes':
        return open
          ? [{ label: 'Changes', icon: 'changes', onSelect: () => openTab(changesTab(open.id)) }]
          : [];
      case 'documents':
        return documentItems;
      case 'dev-env':
        return parts.devEnv;
      case 'pr':
        return pr?.url ? [{ label: `PR ${pr.number}`, icon: 'pr', href: pr.url }] : [];
      case 'cmux':
        return parts.cmux;
      case 'env':
        // The row's "Start the env" is the same command.
        return named.has('dev-env') && envStopped ? parts.env : [...parts.envStart, ...parts.env];
      case 'sync':
        // Each other sync mode is an option of Sync.
        return [...parts.syncPlain, ...parts.sync.map((item) => ({ ...item, sub: true }))];
      case 'auto-merge':
        return parts.autoMerge;
      case 'merge':
        return parts.merge;
      case 'edit':
        return task
          ? [
              {
                label: 'Edit the task',
                icon: 'edit',
                onSelect: () => editTask(task.id, { editing: true }),
              },
            ]
          : [];
      case 'reopen':
        return [
          { label: 'Reopen the task', icon: 'history', onSelect: () => status('in-progress') },
        ];
      case 'fix-status': {
        const fix = node.progress.fixStatus;
        return fix
          ? [{ label: driftFixLabel(fix), icon: 'warn', onSelect: () => status(fix) }]
          : [];
      }
      case 'terminate':
        return endOfWork
          .filter((o) => o.label === TERMINATE)
          .map((o) => ({ ...menuItemOf(o), icon: 'stop' }));
      case 'dismiss':
        return [
          ...(byDefault ? [{ ...menuItemOf(byDefault, 'Dismiss'), icon: 'close' as const }] : []),
          // Each other way to end the work is an option of Dismiss.
          ...endOfWork
            .filter((o) => o !== byDefault && o.label !== TERMINATE)
            .map((o) => ({ ...menuItemOf(o), sub: true })),
          // A Dismiss chain closes an open worktree. A closed one has its Delete only.
          ...(where && !canClose(where) ? parts.close : []),
        ];
      case 'cancel':
        return [
          {
            label: 'Cancel the task',
            icon: 'close',
            danger: true,
            onSelect: () => status('cancelled'),
          },
        ];
      default:
        return [];
    }
  };
  const groups: MenuGroup[] = tools.menu
    .map(({ heading, tools: ids }): MenuGroup => ({
      heading,
      items: ids.flatMap(menuItems),
      column: RIGHT.includes(heading) ? 2 : undefined,
    }))
    .filter((group) => group.items.length > 0);

  return (
    <div
      className={styles.tools}
      data-testid="node-commands"
      data-stage={tools.stage}
      data-first={look.waits ?? undefined}
      data-lead={firstVariant}
    >
      <div className={styles.named}>
        {firstTool}
        {tools.beside.map(besideTool)}
      </div>
      {groups.length > 0 && <Menu label="More actions" groups={groups} columns />}
    </div>
  );
}
