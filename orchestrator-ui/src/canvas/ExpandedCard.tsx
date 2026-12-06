import type { ReactNode } from 'react';
import { useOwnHost } from '../api/host';
import { useWorld } from '../api/useWorld';
import { useCardOperation } from '../console/useConsole';
import { DecisionCard } from '../decisions/DecisionCard';
import { useAgentStream } from '../live/useAgentStream';
import type { Agent, PrState, TaskStatus } from '../protocol/entities';
import { phaseLabel } from '../protocol/phase';
import { buildEnded } from '../protocol/entities';
import { ago, clockTime, silentFor } from '../protocol/time';
import type { MessageItem, TranscriptItem } from '../protocol/transcript';
import { cardPr } from '../selectors/cardPr';
import type { GraphNode } from '../selectors/graph';
import { isLive, nodeIdLine, nodeTitle, nodeWorktree } from '../selectors/graph';
import { endedBadly, nodeUnit, unitWords } from '../selectors/operations';
import { documentTab } from '../selectors/tabs';
import { recentMessages } from '../selectors/transcript';
import { worktreeName } from '../selectors/worktrees';
import { documentLabel, nodeDocuments } from '../selectors/documents';
import { MessageInput } from '../session/MessageInput';
import { RecentMessages } from '../session/RecentMessages';
import { useSendMessage } from '../session/useSendMessage';
import { toolCallTitle } from '../session/toolCards';
import { PanelLink } from '../shell/PanelLink';
import { useAppStore } from '../store/store';
import { AppButton } from '../ui/AppButton';
import { CommandSet } from '../ui/CommandSet';
import { Icon } from '../ui/Icon';
import { NodeIcon } from '../ui/NodeIcon';
import { Tag } from '../ui/Tag';
import { BranchRef } from '../ui/meta/BranchRef';
import { CleanUpFlag } from '../ui/meta/CleanUpFlag';
import { PrRef } from '../ui/meta/PrRef';
import { TaskId } from '../ui/meta/TaskId';
import { WorktreeChip } from '../ui/meta/WorktreeChip';
import { StepMeter } from '../ui/StepMeter';
import { useNow } from '../ui/useNow';
import { useNodeDismiss } from '../session/useEndOfWork';
import { NextChains } from '../worktrees/NextChains';
import { nodeLook, type NodeLook } from './nodeLook';
import { CommRefs, DriftFlag, nodeNote } from './NodeText';
import { StageToolRow } from './StageToolRow';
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
        <AppButton variant="quiet" onClick={() => openConsole(op.id)}>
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
  // A view has at most one primary button: the first tool of an attention
  // card. A Decision on the card holds the answer, so it takes the primary.
  const firstVariant = look.waits === 'attention' && !deciding ? 'primary' : 'ink';
  const before = followed(world.tasks, task?.follows ?? []);

  return (
    <>
      <Head title={nodeTitle(node, idPrefix)} closeControl={closeControl} />
      <div className={`${styles.facts} ${styles.statusLine}`} data-testid="node-id-line">
        {showProject && task && <span className={styles.project}>{task.project}</span>}
        <TaskId id={nodeIdLine(node)} />
        {task && <Tag>{STATUS_WORDS[task.status] ?? task.status}</Tag>}
        <span
          className={`${styles.agentState} ${
            op
              ? endedBadly(op)
                ? styles.ended
                : ''
              : look.waits === 'attention'
                ? styles.needs
                : ''
          }`}
          data-testid="node-state"
        >
          <NodeIcon state={look.mark} built={look.built} waits={look.waits} size={12} decorative />
          <span className="truncate">{op ? unitWords(op) : agentWords(node, look, clock)}</span>
        </span>
        <DriftFlag node={node} />
        {task && <CommRefs ids={task.comms} interactive />}
      </div>
      {(where || pr || look.cleanUp || before) && (
        <div className={styles.where}>
          {where && (
            <div className={styles.facts} data-testid="node-worktree">
              <WorktreeChip name={worktreeName(where, idPrefix)} />
              <BranchRef branch={where.branch || 'detached'} />
            </div>
          )}
          {(pr || look.cleanUp) && (
            <div className={styles.facts} data-testid="node-pr">
              {pr && <PrRef pr={pr} />}
              {look.cleanUp ? (
                <CleanUpFlag kind={look.cleanUp} />
              ) : (
                pr && PR_WORDS[pr.state] && <span>{pr.draft ? 'Draft' : PR_WORDS[pr.state]}</span>
              )}
            </div>
          )}
          {before && (
            <div className={styles.facts} data-testid="node-after">
              <span>After</span>
              <TaskId id={before.project === task?.project ? before.notebookId : before.id} />
              <span className="truncate">{before.title}</span>
            </div>
          )}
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
        <div className={styles.tools}>
          <StageToolRow
            node={node}
            look={look}
            show="row"
            firstVariant={firstVariant}
            onDone={onDone}
          />
        </div>
      </CommandSet>
    </>
  );
}

/** The words of each task status, as the tag of the card says them. */
const STATUS_WORDS: Partial<Record<TaskStatus, string>> = {
  todo: 'Todo',
  'in-progress': 'In progress',
  built: 'Built',
  merged: 'Merged',
  cancelled: 'Cancelled',
};

/** The words of each **PR state** that needs no clean-up. */
const PR_WORDS: Partial<Record<PrState | '', string>> = {
  'ci-running': 'Checks run',
  ready: 'Ready to merge',
  merged: 'Merged',
};

/**
 * The state of a node's agent in words, apart from the status of its task: "No agent", or
 * "Agent" and what the agent does. A wait names what the agent waits for.
 */
function agentWords(node: GraphNode, look: NodeLook, now: number): string {
  const { agent, progress } = node;
  if (!agent) return 'No agent';
  if (look.waits === 'attention') return `Agent waits · ${node.reason || progress.words}`;
  if (look.waits === 'unanswered') {
    const age = ago(agent.lastMessageAt, now);
    return age ? `Agent unanswered · ${age}` : 'Agent unanswered';
  }
  if (!isLive(agent)) return progress.state === 'exited' ? 'Agent exited' : 'Agent stopped';
  // An idle agent has ended its turn. Its phase says nothing of what it does now.
  if (agent.state === 'idle') return 'Agent idle';
  const phase = node.phase ? phaseLabel(node.phase) : null;
  const extra = progress.words !== 'Working' && look.mark === 'working' ? progress.words : null;
  return ['Agent works', phase, extra].filter(Boolean).join(' · ');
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
