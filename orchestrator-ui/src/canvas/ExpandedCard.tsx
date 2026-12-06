import type { ReactNode } from 'react';
import { useStop } from '../api/agents';
import { useOwnHost } from '../api/host';
import { useSetStatus } from '../api/tasks';
import { useWorld } from '../api/useWorld';
import { useCardOperation } from '../console/useConsole';
import { DecisionCard } from '../decisions/DecisionCard';
import { useAgentStream } from '../live/useAgentStream';
import { useEditor } from '../nav/useOverlays';
import { driftFixLabel } from '../protocol/progress';
import type { Agent, Worktree } from '../protocol/entities';
import { buildEnded } from '../protocol/entities';
import { ago, clockTime, silentFor } from '../protocol/time';
import type { MessageItem, TranscriptItem } from '../protocol/transcript';
import { cardPr } from '../selectors/cardPr';
import type { GraphNode } from '../selectors/graph';
import { isLive, nodeIdLine, nodeTitle, nodeWorktree } from '../selectors/graph';
import { endedBadly, nodeUnit, unitWords } from '../selectors/operations';
import { changesTab, documentTab, sessionTab, type TabOf } from '../selectors/tabs';
import { recentMessages } from '../selectors/transcript';
import { worktreeName } from '../selectors/worktrees';
import { documentLabel, nodeDocuments } from '../selectors/documents';
import { MessageInput } from '../session/MessageInput';
import { RecentMessages } from '../session/RecentMessages';
import { endOfWorkItems, useEndOfWork, useNodeDismiss } from '../session/useEndOfWork';
import { START, useLaunchOptions } from '../session/useLaunchOptions';
import { useResumeOptions } from '../session/useResumeOptions';
import { useSendMessage } from '../session/useSendMessage';
import { toolCallTitle } from '../session/toolCards';
import { PanelLink } from '../shell/PanelLink';
import { useOpenPanelTab } from '../shell/useOpenPanelTab';
import { useAppStore } from '../store/store';
import { AppButton } from '../ui/AppButton';
import { CommandSet } from '../ui/CommandSet';
import { Icon } from '../ui/Icon';
import { Menu, type MenuGroup, type MenuItem } from '../ui/Menu';
import { BranchRef } from '../ui/meta/BranchRef';
import { CleanUpFlag } from '../ui/meta/CleanUpFlag';
import { PrRef } from '../ui/meta/PrRef';
import { TaskId } from '../ui/meta/TaskId';
import { WorktreeChip } from '../ui/meta/WorktreeChip';
import { SplitButton } from '../ui/SplitButton';
import { StepMeter } from '../ui/StepMeter';
import { useNow } from '../ui/useNow';
import { CloseControl } from '../worktrees/CloseControl';
import { MergeControl } from '../worktrees/MergeControl';
import { NextChains } from '../worktrees/NextChains';
import { useDevEnvItems } from '../worktrees/useDevEnvItems';
import { nodeLook, type NodeLook } from './nodeLook';
import { CommRefs, DriftFlag, nodeNote, stateWords } from './NodeText';
import { stageTools, type ToolId } from './stageTools';
import styles from './ExpandedCard.module.css';

/**
 * How long a working agent may be silent before its age is worth a mark.
 * One step, not a scale: past this the age is the signal, not the message.
 */
const SILENT_MS = 10 * 60_000;

export interface ExpandedCardProps {
  node: GraphNode;
  /** Whether the card names the node's project. The narrow layout asks while no filter does. */
  showProject?: boolean;
  /** What closes the surface, at the top right of the head. */
  closeControl?: ReactNode;
  /** False while the surface animates shut. */
  open?: boolean;
  /** Called when Dismiss has taken the node off the desk. */
  onDone: () => void;
}

/**
 * What an **Expanded node** says, in the glossary's order. Each surface
 * supplies its own frame round it: the canvas card, the card of kanban and
 * list, and the narrow layout's screen.
 */
export function ExpandedCard(props: ExpandedCardProps) {
  return props.node.operation ? <OpeningCard {...props} /> : <WorkCard {...props} />;
}

/**
 * An **Opening node**'s card: what its operation does, how far it is, and a
 * way to its log. There is no task or agent yet to show anything else of.
 */
function OpeningCard({ node, closeControl, open = true }: ExpandedCardProps) {
  const marked = useCardOperation(nodeUnit(node), open);
  const { idPrefix } = useOwnHost();
  const openConsole = useAppStore((s) => s.openConsole);
  const op = marked ?? node.operation!;
  return (
    <>
      <Head title={nodeTitle(node, idPrefix)} closeControl={closeControl} />
      <div className={styles.facts} data-testid="node-id-line">
        <TaskId id={nodeIdLine(node)} />
        <span className={endedBadly(op) ? styles.ended : undefined}>{unitWords(op)}</span>
      </div>
      <StepMeter op={op} />
      <div className={styles.tools}>
        <AppButton variant="link" onClick={() => openConsole(op.id)}>
          Log
        </AppButton>
      </div>
    </>
  );
}

function Head({ title, closeControl }: { title: string; closeControl: ReactNode }) {
  return (
    <header className={styles.head}>
      <h2 className={`${styles.title} wrap`}>{title}</h2>
      {closeControl}
    </header>
  );
}

function WorkCard({
  node,
  showProject = false,
  closeControl,
  open = true,
  onDone,
}: ExpandedCardProps) {
  const { world } = useWorld();
  const { idPrefix } = useOwnHost();
  const { task, agent } = node;
  const transcript = useAgentStream(agent?.id ?? null);
  const op = useCardOperation(nodeUnit(node), open);
  const dismiss = useNodeDismiss({ agent, taskId: task?.id, onTakenOffDesk: onDone });
  const clock = useNow();
  const look = nodeLook(node);
  // The worktree is where the agent runs, so its branch beats the frontmatter.
  const where = nodeWorktree(world, node);
  const pr = cardPr(node, where);
  const deciding = !!agent && agent.pendingRequestIds.length > 0;
  const unanswered = node.progress.state === 'unanswered';
  const tools = stageTools(node, look, {
    hasPr: !!pr,
    hasWorktree: !!where && !where.isClosed,
    hasAgent: !!agent,
    liveAgent: isLive(agent),
  });
  // A view has at most one primary button: the first tool of an attention
  // card. A Decision on the card holds the answer, so it takes the primary.
  const firstVariant = look.waits === 'attention' && !deciding ? 'primary' : 'ink';
  const before = followed(world.tasks, task?.follows ?? []);

  return (
    <>
      <Head title={nodeTitle(node, idPrefix)} closeControl={closeControl} />
      <div className={styles.facts} data-testid="node-id-line">
        {showProject && task && <span className={styles.project}>{task.project}</span>}
        <TaskId id={nodeIdLine(node)} />
        <span
          className={
            op
              ? endedBadly(op)
                ? styles.ended
                : undefined
              : look.waits === 'attention'
                ? styles.needs
                : undefined
          }
          data-testid="node-state"
        >
          {op ? unitWords(op) : stateWords(node, look, clock)}
        </span>
        {pr && <PrRef number={pr.number} url={pr.url || undefined} />}
        {look.cleanUp && <CleanUpFlag kind={look.cleanUp} />}
        <DriftFlag node={node} />
        {task && <CommRefs ids={task.comms} interactive />}
      </div>
      {where && (
        <div className={styles.facts} data-testid="node-worktree">
          <WorktreeChip name={worktreeName(where, idPrefix)} />
          <BranchRef branch={where.branch || 'detached'} />
        </div>
      )}
      {before && (
        <div className={styles.facts} data-testid="node-after">
          <span>After</span>
          <TaskId id={before.project === task?.project ? before.notebookId : before.id} />
          <span className="truncate">{before.title}</span>
        </div>
      )}
      {op?.state === 'refused' &&
        (op.kind === 'close' || op.kind === 'dismiss') &&
        op.worktreeId !== null && (
          <NextChains
            worktreeId={op.worktreeId}
            dismiss={(chain) => dismiss(chain, op.worktreeId!)}
          />
        )}
      {deciding && agent ? (
        <DecisionCard agent={agent} />
      ) : unanswered && agent ? (
        <UnansweredBox agent={agent} items={transcript.items} clock={clock} />
      ) : (
        <Note node={node} items={transcript.items} clock={clock} />
      )}
      <Documents node={node} />
      {/* While an operation runs on the unit, nothing else may act on it. */}
      <CommandSet disabled={op?.state === 'running'}>
        <StageToolRow
          node={node}
          look={look}
          where={where}
          prUrl={pr?.url ?? ''}
          prNumber={pr?.number ?? 0}
          first={tools.first}
          firstVariant={firstVariant}
          beside={tools.beside}
          menu={tools.menu}
          onDone={onDone}
        />
      </CommandSet>
    </>
  );
}

/**
 * The node's documents, one quiet link each, as the **Tab picker** labels
 * them. A document that awaits review is also the Review tool's target.
 */
function Documents({ node }: { node: GraphNode }) {
  const { world } = useWorld();
  const docs = nodeDocuments(world, node.task?.id ?? null, node.agent?.id ?? null);
  if (docs.length === 0) return null;
  return (
    <nav className={styles.documents} data-testid="node-documents" aria-label="Documents">
      {docs.map((d) => (
        <PanelLink
          key={`${d.doc.id}#${d.fragment ?? ''}`}
          tab={documentTab(d.doc.id, { fragment: d.fragment })}
          className={styles.document}
          icon={false}
        >
          <Icon name="doc" />
          <span className="truncate">{documentLabel(d)}</span>
        </PanelLink>
      ))}
    </nav>
  );
}

/** The first task the node follows whose build has not ended, or undefined with none. */
function followed(
  tasks: ReturnType<typeof useWorld>['world']['tasks'],
  follows: readonly string[],
) {
  for (const id of follows) {
    const t = tasks[id];
    if (t && !buildEnded(t)) return t;
  }
  return undefined;
}

/**
 * The note: the attention summary of a node that needs the user, else the
 * agent's own note, else what it last said. The age is that of the last
 * message: a note is not speech, so an agent that noted once does not look
 * alive for ever.
 */
function Note({ node, items, clock }: { node: GraphNode; items: TranscriptItem[]; clock: number }) {
  const { agent } = node;
  const note = nodeNote(node);
  const running = [...items]
    .reverse()
    .find((i) => i.type === 'tool_call' && i.status === 'running');
  if (!note && !running) return null;
  const spokeAt = agent?.lastMessageAt ?? '';
  const age = agent ? ago(spokeAt, clock) : '';
  // An idle agent's silence is not alarming; a working one's is the stall this shows.
  const quiet = silentFor(spokeAt, clock);
  const silent = agent?.state === 'processing' && quiet !== null && quiet >= SILENT_MS;
  const ownNote = !!agent?.lastNote && note === agent.lastNote;
  return (
    <div className={styles.note} data-silent={(age && silent) || undefined}>
      <div className={styles.noteHead}>
        <span>Now</span>
        {age && (
          <time
            data-testid="now-age"
            className={silent ? styles.silent : undefined}
            dateTime={spokeAt}
            title={clockTime(spokeAt, clock)}
          >
            {age} ago
          </time>
        )}
      </div>
      <p className={`${styles.said} wrap`} data-note={ownNote ? '' : undefined}>
        {note}
        {running && running.type === 'tool_call' && (
          <span className={`${styles.running} truncate`}>
            {running.tool} {toolCallTitle(running)}
          </span>
        )}
      </p>
    </div>
  );
}

/**
 * What an unanswered agent last said, and the reply to it. The reply goes to
 * the session from here, so the session need not be open.
 */
function UnansweredBox({
  agent,
  items,
  clock,
}: {
  agent: Agent;
  items: TranscriptItem[];
  clock: number;
}) {
  const send = useSendMessage(agent.id);
  const recent = recentMessages(items);
  const age = ago(agent.lastMessageAt, clock);
  // Until the transcript arrives the agent's `lastMessage` stands in. It is
  // one message, and the server cuts it short.
  const said: MessageItem[] =
    recent.length > 0
      ? recent
      : [
          {
            id: `${agent.id}-last`,
            ts: agent.lastMessageAt,
            type: 'message',
            role: 'assistant',
            markdown: agent.lastMessage,
          },
        ];
  return (
    <section className={styles.unanswered} data-testid="unanswered">
      <div className={styles.noteHead}>
        <span>Last said</span>
        {age && (
          <time
            data-testid="now-age"
            dateTime={agent.lastMessageAt}
            title={clockTime(agent.lastMessageAt, clock)}
          >
            {age} ago
          </time>
        )}
      </div>
      <div className={styles.recent} data-testid="recent-messages">
        <RecentMessages items={said} />
      </div>
      <MessageInput
        inline
        project={agent.project}
        bucket={`agent-${agent.id}`}
        agentId={agent.id}
        {...send}
      />
    </section>
  );
}

/** The words of each tool that has fixed words. */
const LABELS: Partial<Record<ToolId, string>> = {
  edit: 'Edit',
  cancel: 'Cancel',
  'open-session': 'Open the session',
  stop: 'Stop',
  changes: 'Changes',
  'edit-task': 'Edit the task',
  'dev-env': 'Open the dev env',
  review: 'Review',
  'stop-agent': 'Stop the agent',
  'cancel-task': 'Cancel the task',
  reopen: 'Reopen the task',
};

/**
 * The **Stage tools** of a node: the first tool as a button, the tools beside
 * it as quiet actions and links, and the rest in a menu.
 */
function StageToolRow({
  node,
  look,
  where,
  prUrl,
  prNumber,
  first,
  firstVariant,
  beside,
  menu,
  onDone,
}: {
  node: GraphNode;
  look: NodeLook;
  where: Worktree | undefined;
  prUrl: string;
  prNumber: number;
  first: ToolId | null;
  firstVariant: 'primary' | 'ink';
  beside: ToolId[];
  menu: ToolId[];
  onDone: () => void;
}) {
  const { task, agent } = node;
  const setStatus = useSetStatus();
  const stop = useStop();
  const { open: editTask } = useEditor();
  const openTab = useOpenPanelTab();
  const launch = useLaunchOptions(task?.actionable ? task : undefined, { words: START });
  const resume = useResumeOptions(agent && !isLive(agent) ? agent : undefined);
  const endOfWork = useEndOfWork({ agent, taskId: task?.id, where, onTakenOffDesk: onDone });
  const devEnv = useDevEnvItems(where);
  const status = (to: Parameters<typeof setStatus.mutateAsync>[0]['status']) =>
    task ? setStatus.mutateAsync({ taskId: task.id, status: to }) : Promise.resolve();
  type LinkTab = TabOf<'session' | 'document' | 'changes'>;
  const reviewTab: LinkTab | null = (() => {
    const documentId = node.attention.find((a) => a.documentId)?.documentId;
    if (documentId) return documentTab(documentId);
    return agent ? sessionTab(agent.id) : null;
  })();
  const tabOf = (tool: ToolId): LinkTab | null => {
    if (tool === 'open-session') return agent ? sessionTab(agent.id) : null;
    if (tool === 'changes') return where ? changesTab(where.id) : null;
    if (tool === 'review') return reviewTab;
    return null;
  };
  const run = (tool: ToolId): (() => unknown) | null => {
    switch (tool) {
      case 'edit':
      case 'edit-task':
        return task ? () => editTask(task.id, { editing: true }) : null;
      case 'cancel':
      case 'cancel-task':
        return () => status('cancelled');
      case 'reopen':
        return () => status('in-progress');
      case 'fix-status':
        return node.progress.fixStatus ? () => status(node.progress.fixStatus!) : null;
      case 'stop':
      case 'stop-agent':
        return agent ? () => stop.mutateAsync({ agentId: agent.id }) : null;
      default: {
        const tab = tabOf(tool);
        return tab ? () => openTab(tab) : null;
      }
    }
  };

  const leadClass = `${styles.lead} ${firstVariant === 'primary' ? styles.leadPrimary : ''}`;
  const firstTool = (() => {
    if (!first || first === 'reply') return null;
    const tab = tabOf(first);
    if (tab)
      return (
        <PanelLink tab={tab} className={leadClass} icon={false}>
          {first === 'review' ? <Icon name="doc" /> : <Icon name="session" />}
          {LABELS[first]}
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
        return where ? <MergeControl worktree={where} /> : null;
      case 'close-worktree':
        return where ? <CloseControl worktree={where} /> : null;
      case 'pr':
        return prUrl ? (
          <a className={leadClass} href={prUrl} target="_blank" rel="noreferrer">
            <Icon name="external" />
            PR {prNumber}
          </a>
        ) : null;
      default: {
        const action = run(first);
        return action ? (
          <AppButton
            variant={firstVariant}
            icon={<Icon name="edit" />}
            onClick={() => action() as Promise<unknown> | undefined}
          >
            {LABELS[first]}
          </AppButton>
        ) : null;
      }
    }
  })();

  const besideTool = (tool: ToolId) => {
    const tab = tabOf(tool);
    if (tab)
      return (
        <PanelLink key={tool} tab={tab} className={styles.beside} icon={false}>
          <Icon name={tool === 'changes' ? 'changes' : 'session'} />
          {LABELS[tool]}
        </PanelLink>
      );
    if (tool === 'pr')
      return prUrl ? (
        <a key={tool} className={styles.beside} href={prUrl} target="_blank" rel="noreferrer">
          <Icon name="external" />
          PR {prNumber}
        </a>
      ) : null;
    const action = run(tool);
    if (!action) return null;
    return (
      <AppButton
        key={tool}
        variant="quiet"
        icon={<Icon name={tool === 'stop' ? 'stop' : 'edit'} />}
        onClick={() => action() as Promise<unknown> | undefined}
      >
        {LABELS[tool]}
      </AppButton>
    );
  };

  const menuItem = (tool: ToolId): MenuItem | MenuItem[] | null => {
    if (tool === 'dismiss') return null;
    if (tool === 'dev-env')
      return devEnv.length > 0
        ? devEnv
        : { label: LABELS[tool]!, disabled: true, detail: 'The dev env is not running' };
    if (tool === 'fix-status' && node.progress.fixStatus) {
      const fix = node.progress.fixStatus;
      return { label: driftFixLabel(fix), onSelect: () => status(fix) };
    }
    const action = run(tool);
    if (!action) return null;
    return {
      label: LABELS[tool] ?? tool,
      onSelect: () => action() as Promise<unknown> | void,
    };
  };
  const items = menu.flatMap((tool) => menuItem(tool) ?? []);
  const groups: MenuGroup[] = [];
  if (items.length > 0) groups.push({ items });
  if (menu.includes('dismiss') && endOfWork.length > 0) {
    groups.push({ heading: 'End the work', items: endOfWorkItems(endOfWork) });
  }

  return (
    <div
      className={styles.tools}
      data-testid="node-commands"
      data-first={look.waits ?? undefined}
      data-lead={firstVariant}
    >
      {firstTool}
      {beside.map(besideTool)}
      <span className={styles.spacer} />
      {groups.length > 0 && <Menu label="More actions" groups={groups} />}
    </div>
  );
}
