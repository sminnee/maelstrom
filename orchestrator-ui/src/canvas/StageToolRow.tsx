import type { ReactNode } from 'react';
import { driftFixLabel } from '../protocol/progress';
import { documentLabel, documentMenuLabels } from '../selectors/documents';
import type { GraphNode } from '../selectors/graph';
import { changesTab, devEnvTab, documentTab } from '../selectors/tabs';
import { canClose } from '../selectors/worktrees';
import { menuItemOf, TERMINATE } from '../session/useEndOfWork';
import { PanelLink } from '../shell/PanelLink';
import type { PanelTab } from '../store/uiSlice';
import { AppButton } from '../ui/AppButton';
import { Icon } from '../ui/Icon';
import { Menu, type MenuGroup, type MenuItem } from '../ui/Menu';
import { SplitButton } from '../ui/SplitButton';
import { AutoMergeControl } from '../worktrees/AutoMergeControl';
import { MergeControl } from '../worktrees/MergeControl';
import { syncItems } from '../worktrees/useWorktreeMenuParts';
import type { NodeLook } from './nodeLook';
import { stageTools, type MenuHeading, type ToolId } from './stageTools';
import { TAB_TOOLS, TOOL_WORDS as TOOLS, useToolActions } from './useToolActions';
import styles from './StageToolRow.module.css';

/** The groups of the right column of the menu: what changes the work, and what ends it. */
const RIGHT: readonly MenuHeading[] = ['Branch', 'Task', 'End the work'];

export interface StageToolRowProps {
  node: GraphNode;
  look: NodeLook;
  /**
   * `primary` on the one attention item of a view that has the primary button. `ghost` when
   * another part of the view holds that primary button.
   */
  firstVariant: 'primary' | 'ink' | 'ghost';
  /** The panel tab in view. The tool that opens it is in no part of the row. */
  tabInView?: PanelTab | null;
  /** Called when Dismiss has taken the node off the desk. */
  onDone: () => void;
  /** Keep the row on one line: the Task bar is one line high. */
  oneLine?: boolean;
}

/**
 * The **Stage tools** of a node: the first tool as a button, the tools beside it as quiet
 * actions and links, and each other tool in a menu. It reads the worktree, the PR and the
 * documents of the node itself, so each view passes a node only.
 */
export function StageToolRow({
  node,
  look,
  firstVariant,
  tabInView,
  onDone,
  oneLine = false,
}: StageToolRowProps) {
  const {
    task,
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
  } = useToolActions(node, onDone);
  const omit = tabInView ? TAB_TOOLS.filter((tool) => tabKey(tool) === tabInView.key) : [];
  const tools = stageTools(node, look, facts, omit);

  const envStopped = (open?.env?.state ?? 'stopped') === 'stopped';
  const startEnv = parts.envStart[0];
  const prLink = (className: string) =>
    pr?.url ? (
      <a key="pr" className={className} href={pr.url} target="_blank" rel="noreferrer">
        <Icon name="pr" />
        PR {pr.number}
      </a>
    ) : null;

  const leadClass = `${styles.lead} ${
    firstVariant === 'primary'
      ? styles.leadPrimary
      : firstVariant === 'ghost'
        ? styles.leadGhost
        : ''
  }`;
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
          <AppButton variant={firstVariant} icon={<Icon name="edit" />} onClick={editTask}>
            Edit
          </AppButton>
        ) : null;
      // The reply field of the card is the first tool of an unanswered agent.
      default:
        return null;
    }
  })();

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
            className={styles.beside}
            icon={<Icon name="edit" />}
            onClick={editTask}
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
              className={`${styles.beside} ${styles.devEnv}`}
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
            className={styles.beside}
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
        return open ? (
          <AutoMergeControl key={tool} worktree={open} className={styles.beside} />
        ) : null;
      // One way to end the work is a quiet word. More ways keep the chevron of the first tool's
      // Dismiss, as the ⋯ menu leaves out a tool the row shows.
      case 'dismiss':
        if (endOfWork.length > 1)
          return (
            <SplitButton
              key={tool}
              variant="quiet"
              menuLabel="More ways to end the work"
              options={endOfWork}
            />
          );
        return dismissDefault ? (
          <AppButton
            key={tool}
            variant="quiet"
            className={styles.beside}
            icon={<Icon name="close" />}
            processingChildren={dismissDefault.processing}
            onClick={dismissDefault.run}
          >
            Dismiss
          </AppButton>
        ) : null;
      default:
        return null;
    }
  };

  const docLabels = documentMenuLabels(docs);
  const documentItems: MenuItem[] = docs.map((d, i) => ({
    label: docLabels[i]!,
    hint: documentLabel(d),
    icon: 'doc',
    onSelect: () => openTab(documentTab(d.doc.id, { fragment: d.fragment })),
  }));
  const dismissDefault = endOfWork.find((o) => o.isDefault);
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
        return syncItems(parts);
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
                onSelect: editTask,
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
          ...(dismissDefault
            ? [{ ...menuItemOf(dismissDefault, 'Dismiss'), icon: 'close' as const }]
            : []),
          // Each other way to end the work is an option of Dismiss.
          ...endOfWork
            .filter((o) => o !== dismissDefault && o.label !== TERMINATE)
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
      data-one-line={oneLine || undefined}
    >
      <div className={styles.named}>
        {firstTool}
        {tools.beside.map(besideTool)}
      </div>
      {groups.length > 0 && <Menu label="More actions" groups={groups} columns />}
    </div>
  );
}
