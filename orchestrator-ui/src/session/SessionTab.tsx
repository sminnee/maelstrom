import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { FactsRow } from '../ui/meta/FactsRow';
import type { TranscriptHandlers } from './Transcript';
import {
  useAgent,
  useAnswer,
  useApprove,
  useDeny,
  useInterrupt,
  useResume,
  useSay,
  useSetMode,
} from '../api/agents';
import { useClient } from '../api/client';
import type { Attachment } from '../api/attachments';
import { useOperationEnd } from '../api/operations';
import { useHost, useOwnHost } from '../api/host';
import { useWorld } from '../api/useWorld';
import { AgentStreamsContext, useAgentStream } from '../live/useAgentStream';
import type { Agent, BackgroundShell, RemoteHostState } from '../protocol/entities';
import { modelLabel } from '../protocol/models';
import { nextMode } from '../protocol/modes';
import { contextSize } from '../protocol/tokens';
import { gateOf } from '../selectors/gate';
import { finishedSubagentsOf, subagentsOf } from '../selectors/agents';
import { progressOf } from '../protocol/progress';
import { sessionTab } from '../selectors/tabs';
import { answeredOnCanvas } from '../selectors/transcript';
import { PanelLink } from '../shell/PanelLink';
import { ScreenSheet } from '../shell/ScreenChrome';
import { SheetMenu } from '../worktrees/WorktreeControls';
import { SessionStatus } from './SessionStatus';
import { useScreenChrome } from '../shell/screenChromeContext';
import { useLayoutMode } from '../layout/useLayoutMode';
import { useCard } from '../nav/useCard';
import { actionIcon } from '../ui/actionIcons';
import { AppButton } from '../ui/AppButton';
import { DecisionCard } from '../decisions/DecisionCard';
import { LaterRow } from '../decisions/LaterRow';
import { useDecisionWaits } from '../decisions/useDecisionWaits';
import { waitText, waitWords } from '../decisions/waitWords';
import { nodeToolFacts, stageTools } from '../canvas/stageTools';
import { useDeskNode } from '../canvas/useDeskNode';
import { stateWords as nodeStateWords } from '../canvas/NodeText';
import { isLive, nodeTitle } from '../selectors/graph';
import { useAppStore } from '../store/store';
import { Menu, type MenuGroup } from '../ui/Menu';
import { NodeIcon } from '../ui/NodeIcon';
import { TaskId } from '../ui/meta/TaskId';
import { useNow } from '../ui/useNow';
import { endOfWorkItems, menuItemOf, useEndOfWork } from './useEndOfWork';
import { useResumeOptions } from './useResumeOptions';
import { awaitCompact } from './awaitCompact';
import { decisionCall } from './cards/decision';
import { DECLINE_REASON } from './cards/QuestionPrompt';
import { MessageInput } from './MessageInput';
import { agentPrompts } from '../selectors/prompts';
import { PromptCards } from '../prompts/PromptCard';
import { useCompactFirst } from './compactFirst';
import { useSendMessage } from './useSendMessage';
import { useVoice } from '../voice/useVoice';
import { Transcript } from './Transcript';
import styles from './SessionTab.module.css';

/**
 * What `Compact` says to the agent.
 *
 * A slash command reaches Claude Code as the text of a user turn. That is the
 * path `task.build_prompt` already uses, so this is an ordinary `say` rather
 * than a command of maelstrom's own.
 */
const COMPACT_COMMAND = '/compact';

/**
 * How many events the session tab draws, and how many a Show more adds.
 *
 * Mounting a whole long session is what made opening one sluggish: every
 * message parses markdown and every tool call builds a disclosure. See
 * `docs/dev/orchestrator-ui.md`.
 */
const WINDOW = 50;

/**
 * Whether the container sits at its tail.
 *
 * The slack is not optional: sub-pixel rounding and a fractional device pixel
 * ratio leave a fully scrolled container a fraction short, so an exact test
 * reads as "not at the bottom" and the transcript stops following.
 */
const SCROLL_SLACK = 4;
function atBottom(el: HTMLElement): boolean {
  return el.scrollHeight - el.scrollTop - el.clientHeight <= SCROLL_SLACK;
}

/**
 * The rich transcript plus an input. VS-Code-extension-like, not a terminal.
 *
 * A subagent opens in the same tab, read-only, and a parent lists its
 * subagents in a strip beneath the transcript. See `docs/dev/orchestrator-ui.md`.
 *
 * With `controls`, the head also carries Resume, unless the panel's **Task bar**
 * names it as the first tool of the session's node. It carries the end-of-work
 * control when the session has no desk node: the Task bar has it otherwise. The panel passes it; the narrow layout does not, and keeps
 * those controls on the node alone. Off desk and Dismiss close the node's
 * tabs, this one too.
 */
export function SessionTab({ agentId, controls }: { agentId: string; controls?: boolean }) {
  const approve = useApprove();
  const deny = useDeny();
  const answer = useAnswer();
  const say = useSay();
  const send = useSendMessage(agentId);
  const setMode = useSetMode();
  const interrupt = useInterrupt();
  const streams = useContext(AgentStreamsContext);
  if (!streams) throw new Error('SessionTab outside LiveProvider');
  const { world } = useWorld();
  const remoteHosts = useHost().data?.host?.remoteHosts ?? [];
  const agent = world.agents[agentId];
  const task = agent ? world.tasks[agent.taskId] : undefined;
  const isChild = Boolean(agent?.parent);
  const children = subagentsOf(world, agentId);
  const finished = finishedSubagentsOf(world, agentId);
  const transcript = useAgentStream(agentId);
  const voice = useVoice(transcript.items, send.onSend);
  const bottom = useRef<HTMLDivElement>(null);
  // Whether the reader sits at the tail. Written by the scroll event rather
  // than read during render, where the new event is already in the layout and
  // every reader would measure as being at the bottom.
  const following = useRef(true);
  // The compact wait outlives the render that started it, and an exit never
  // reaches the transcript store the wait subscribes to. So the wait hands
  // back a way to end it, and the effect below calls that when the agent goes.
  const abandonCompact = useRef<((reason: string) => void) | null>(null);
  const exited = agent?.state === 'exited';
  useEffect(() => {
    if (exited) abandonCompact.current?.('The agent exited before it compacted.');
  }, [exited]);
  // Voice says to a live agent. A send to a Stopped session resumes it.
  useEffect(() => {
    if (exited && voice.on) voice.toggle();
  }, [exited, voice]);
  // A resume from the composer waits for its operation, which outlives the tab.
  const operationEnd = useOperationEnd();
  const leaving = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    leaving.current = controller;
    return () => controller.abort();
  }, []);
  const count = transcript.items.length;
  // The oldest event the reader has revealed, by id. `null` tracks the tail.
  //
  // An id, not an index: the server drops from the front of its own list past
  // 5000 and a lagging reconnect replaces the array outright, so an index
  // silently comes to name a different event. An anchor that is no longer in
  // the transcript has been dropped, so the window falls back to the tail.
  //
  // The component is keyed on `agentId`, so this needs no reset of its own.
  const [anchor, setAnchor] = useState<string | null>(null);
  const anchored = anchor === null ? -1 : transcript.items.findIndex((i) => i.id === anchor);
  const start = anchored >= 0 ? anchored : Math.max(0, count - WINDOW);
  const visible = transcript.items.slice(start);
  // The narrow layout draws no card under a session, so nothing there answers for it.
  const card = useCard().expandedNodeId;
  const expandedNodeId = useLayoutMode() === 'narrow' ? null : card;
  // On a phone, Stop and the facts take the status row; the rest takes the side sheet.
  const chrome = useScreenChrome();
  // A free agent draws under its own id, a task node under its task's.
  const deferred =
    !!agent?.pendingRequestIds.length && answeredOnCanvas(expandedNodeId, agent.taskId || agent.id);
  // Waits the user put aside with Answer later. Any other wait takes the foot, once the
  // agent's detail holds it: until then the composer and the transcript's prompt row stay.
  const later = useAppStore((s) => s.ui.later);
  const pending = agent && !isChild ? agent.pendingRequestIds : [];
  const putAside = pending.filter((id) => later.includes(id));
  const waits = useDecisionWaits(isChild ? null : agent, 'session');
  const drawn = deferred ? [] : waits.map((w) => w.requestId);
  const asks = drawn.length > 0;
  const { idPrefix } = useOwnHost();
  const clock = useNow();
  const resume = useResumeOptions(agent && !isLive(agent) ? agent : undefined);
  const resumeAgent = useResume();
  // The composer keeps the message until the resume ends: a failed resume
  // refuses the send, so the text is not lost.
  const resumeWith = async (text: string, attachments: Attachment[], compact: boolean) => {
    const { operationId } = await resumeAgent.mutateAsync({ agentId, text, attachments, compact });
    const op = await operationEnd(operationId, leaving.current!.signal);
    if (op.state !== 'done') throw new Error(op.words || 'The session did not resume.');
  };
  const compactFirst = useCompactFirst(agent);
  const agentWorktree = agent ? world.worktrees[agent.worktreeId] : undefined;
  const endOfWork = useEndOfWork({ agent, where: agentWorktree });
  // The side sheet holds the worktree's actions: a phone has no Task bar.
  const sheetWorktree = agentWorktree && !agentWorktree.isClosed ? agentWorktree : undefined;
  const desk = useDeskNode(agent ? agent.taskId || agent.id : null);
  const node = desk?.node;
  const look = desk?.look;
  const { data: client } = useClient();
  // The Task bar has Resume only as the first tool of its stage, and only for the node's own
  // agent. Each other exited session keeps Resume in its head.
  const barResumes =
    !!desk &&
    desk.node.agent?.id === agentId &&
    stageTools(desk.node, desk.look, nodeToolFacts(world, client, desk.node)).first === 'resume';
  const ownResume = !!controls && !barResumes;
  const ownEndOfWork = !!controls && !node;

  // A partial message grows without adding an item, so its length is the
  // second thing the follow watches. It is not always the last item: a message
  // sent while the agent writes lands after it.
  const growing = transcript.items.findLast((i) => i.type === 'message' && i.partial);
  const tailLength = growing?.type === 'message' ? growing.markdown.length : 0;

  // Keyed on the whole transcript's length, never on the drawn slice's: the
  // slice would scroll the reader to the bottom on every Show more.
  useEffect(() => {
    if (!following.current) return;
    bottom.current?.scrollIntoView?.({ block: 'end' });
  }, [count, tailLength]);

  // One object across renders, so the transcript's memoised rows hold.
  const answerAsync = answer.mutateAsync;
  const denyAsync = deny.mutateAsync;
  const approveAsync = approve.mutateAsync;
  const interruptAsync = interrupt.mutateAsync;
  const handlers = useMemo<TranscriptHandlers>(
    () =>
      isChild
        ? {}
        : {
            onAnswer: (requestId, answers) => answerAsync({ agentId, requestId, answers }),
            onDecline: (requestId) => denyAsync({ agentId, requestId, reason: DECLINE_REASON }),
            onDeclineAndStop: () => interruptAsync({ agentId }),
            onDecide: (requestId, decision, reason) => {
              const call = decisionCall(decision, reason);
              return call.act === 'deny'
                ? denyAsync({ agentId, requestId, reason: call.reason })
                : approveAsync({ agentId, requestId, remember: call.remember });
            },
          },
    [isChild, agentId, answerAsync, denyAsync, approveAsync, interruptAsync],
  );

  if (!agent) return <div className={styles.empty}>Agent {agentId} is gone.</div>;
  // Where the agent runs, what it runs on, how full its context is and what
  // the session has cost so far. A free agent has no task to carry any of
  // this, so its transcript is the only place it can be said. Empty fields
  // drop out, as on the node card.
  const where = world.worktrees[agent.worktreeId];
  const metaParts = [
    // The **Remote host** the agent runs on, first: a reader acts on it.
    hostWords(agent.host, remoteHosts),
    // The qualified folder id, where the node card shows the bare nato word:
    // the card has a project above it to carry the prefix and this line has
    // nothing, so `bravo` alone would not say which project's bravo.
    agent.worktreeId,
    where?.branch || task?.branch || '',
    modelLabel(agent.model),
    contextSize(agent.contextTokens),
    agent.costUsd ? `$${agent.costUsd.toFixed(2)}` : '',
  ].filter(Boolean);
  // Compacting is a turn like any other, so the agent must be free to take
  // one: not mid-turn, not blocked on a person, not gone. A background shell
  // holds no turn open. The button owns the send itself, so an in-flight one
  // is its business rather than this rule's.
  const free = agent.state === 'idle' || agent.state === 'background';
  const canCompact = free && agent.pendingRequestIds.length === 0;
  const compactTitle =
    agent.state === 'exited'
      ? 'The agent has exited.'
      : agent.pendingRequestIds.length > 0
        ? 'The agent is waiting on you. Answer it first.'
        : !free
          ? 'The agent is working. Compacting waits for the turn to end.'
          : 'Compact the conversation, so the session keeps room to work.';
  // Only while the agent runs a turn. The daemon also interrupts a waiting
  // agent, but that denies the open ask — see CONTEXT.md, "Interrupt".
  const canInterrupt = agent.state === 'processing' && agent.pendingRequestIds.length === 0;
  // Exited, then waiting, then the state: `awaiting-question` is not
  // `processing`, so testing the state first would tell a waiting agent it is
  // "not running a turn", which is wrong and unhelpful.
  const interruptTitle =
    agent.state === 'exited'
      ? 'The agent has exited.'
      : agent.pendingRequestIds.length > 0
        ? 'The agent is waiting on you. Answer or deny the ask instead.'
        : agent.state !== 'processing'
          ? 'The agent is not running a turn.'
          : 'Abandon the turn the agent is running. The agent stays alive.';
  const label = isChild ? `${agent.id} · ${agent.description}` : agent.id;
  // The words the expanded card says of the node, else the agent's own reading.
  const stateWords =
    node && look
      ? nodeStateWords(node, look, clock)
      : progressOf(task, agent, Object.values(world.attention), gateOf(world, agent)).words;
  const title = isChild ? label : node ? nodeTitle(node, idPrefix) : task?.title || agent.id;
  const metaText = metaParts.join(' · ');
  // The phone's screen head names the worktree and the branch, so the status row leaves them
  // out. It keeps the remote host: a reader acts on it.
  const statusText = [
    hostWords(agent.host, remoteHosts),
    modelLabel(agent.model),
    contextSize(agent.contextTokens),
  ]
    .filter(Boolean)
    .join(' · ');
  const stop = (
    <AppButton
      icon={actionIcon('stop')}
      variant="quiet"
      inline
      className={styles.stop}
      disabled={!canInterrupt}
      title={interruptTitle}
      onClick={() => interrupt.mutateAsync({ agentId })}
    >
      Stop
    </AppButton>
  );
  const runCompact = async () => {
    const standIn = streams.sendLocal(agentId, COMPACT_COMMAND);
    // `say` resolves when the server accepts the relay, which is all the
    // relay does. The compaction takes 10s–130s after that, so the item
    // holds until the boundary says it ended.
    await say.mutateAsync({ agentId, text: COMPACT_COMMAND }).catch((err) => {
      standIn.remove();
      throw err;
    });
    standIn.confirm();
    await awaitCompact(agentId, (abandon) => {
      abandonCompact.current = abandon;
    });
  };
  // Stop is the one action the head names. The rest are in its "more" menu.
  const [resumeFirst, ...resumeRest] = ownResume ? resume : [];
  const mode = agent.permissionMode;
  const groups: MenuGroup[] = [
    {
      items: [
        {
          label: 'Compact',
          processing: 'Compacting…',
          disabled: !canCompact,
          detail: canCompact ? undefined : compactTitle,
          onSelect: runCompact,
        },
        ...(mode
          ? [
              {
                label: `Permission mode: ${mode}`,
                detail: `Switch to ${nextMode(mode)}`,
                onSelect: () => setMode.mutateAsync({ agentId, mode: nextMode(mode) }),
              },
            ]
          : []),
      ],
    },
    ...(resumeRest.length > 0
      ? [{ heading: 'Resume', items: resumeRest.map((o) => menuItemOf(o)) }]
      : []),
    ...(ownEndOfWork && endOfWork.length > 0
      ? [{ heading: 'End the work', items: endOfWorkItems(endOfWork) }]
      : []),
  ];
  // While a Decision shows, the agent waits on the user: Stop has nothing to stop.
  const lead = resumeFirst ? (
    <AppButton
      icon={actionIcon('resume')}
      variant="quiet"
      className={styles.stop}
      processingChildren={resumeFirst.processing}
      onClick={resumeFirst.run}
    >
      {resumeFirst.label}
    </AppButton>
  ) : (
    !asks && stop
  );
  const more = <Menu label="More session actions" groups={groups} />;
  const strips = (
    <>
      {children.length > 0 && <SubagentStrip agents={children} />}
      {agent.backgroundShells.length > 0 && <BackgroundShellStrip tasks={agent.backgroundShells} />}
      {finished.length > 0 && <FinishedSubagents agents={finished} />}
    </>
  );
  const facts = (
    <FactsRow className={styles.facts} testId="session-head-row">
      {!isChild && task && <TaskId id={chrome ? task.notebookId || task.id : task.id} />}
      {!isChild && !task && <TaskId id={agent.id} />}
      <span
        className={`${styles.state} truncate`}
        data-state={agent.state}
        data-needs={look?.waits === 'attention' || undefined}
        title={stateWords}
        data-testid="session-state"
      >
        {stateWords}
      </span>
      {!isChild && (chrome ? statusText : metaText) && (
        <span className={`${styles.soft} truncate`} title={chrome ? statusText : metaText}>
          {chrome ? statusText : metaText}
        </span>
      )}
    </FactsRow>
  );
  return (
    <div className={styles.session} data-testid="session-tab">
      {chrome ? (
        <>
          <SessionStatus
            node={isChild ? undefined : node}
            facts={facts}
            stop={!isChild && !asks && stop}
          />
          <ScreenSheet>
            <div className={styles.sheet}>
              {!isChild && <SheetMenu worktree={sheetWorktree} lead={groups} />}
              {strips}
            </div>
          </ScreenSheet>
        </>
      ) : (
        <div className={styles.head} data-testid="session-head">
          {look && !isChild && (
            <span className={styles.icon}>
              <NodeIcon
                state={look.mark}
                built={look.built}
                waits={look.waits}
                size={20}
                decorative
              />
            </span>
          )}
          <div className={styles.title}>
            <div className={`${styles.heading} truncate`} title={title}>
              {title}
            </div>
            {facts}
          </div>
          {!isChild && (
            <span className={styles.standing}>
              {lead}
              {more}
            </span>
          )}
        </div>
      )}
      <div
        className={styles.scroll}
        data-testid="transcript-scroll"
        onScroll={(e) => {
          following.current = atBottom(e.currentTarget);
        }}
      >
        {transcript.status === 'connecting' && count === 0 && (
          <div className={styles.empty}>Loading the transcript…</div>
        )}
        {transcript.status === 'reconnecting' && (
          <div className={styles.empty} role="status">
            Reconnecting to the transcript…
          </div>
        )}
        {transcript.status === 'ended' && (
          <div className={styles.empty} role="status">
            The server no longer knows this agent.
          </div>
        )}
        <Transcript
          items={visible}
          hiddenCount={start}
          revealSize={WINDOW}
          onShowMore={() => setAnchor(transcript.items[Math.max(0, start - WINDOW)]?.id ?? null)}
          truncatedBefore={transcript.truncatedBefore}
          deferredRequestIds={deferred ? agent.pendingRequestIds : []}
          liveRequestIds={deferred ? [] : [...drawn, ...putAside]}
          handlers={handlers}
        />
        <div ref={bottom} />
      </div>
      {!chrome && strips}
      {!isChild && agent && <PromptCards items={agentPrompts(world, agent.id)} />}
      {!isChild &&
        (asks ? (
          <DecisionCard agent={agent} variant="session" said={chrome ? 1 : 3} />
        ) : (
          <>
            {putAside.length > 0 && !deferred && <WaitsRow agent={agent} requestIds={putAside} />}
            <MessageInput
              project={agent.project}
              bucket={`agent-${agentId}`}
              agentId={agentId}
              voice={exited ? undefined : voice}
              placeholder={exited ? 'Write to resume the session…' : undefined}
              compactFirst={
                compactFirst.offered
                  ? { on: compactFirst.on, onChange: compactFirst.set }
                  : undefined
              }
              onRun={
                exited
                  ? () =>
                      Promise.reject(
                        new Error('The agent has exited. Send a message to resume it.'),
                      )
                  : send.onRun
              }
              onSend={(text, attachments) => {
                const compact = compactFirst.on;
                const sent = exited
                  ? resumeWith(text, attachments, compact)
                  : send.onSend(text, attachments, compact);
                return sent.then(compactFirst.reset);
              }}
            />
          </>
        ))}
    </div>
  );
}

/**
 * The row of the waits the user put aside with Answer later, above the
 * composer: the kind of the first wait put aside in Seal, what it asks, then Review, which
 * brings the Decision back. The node stays an attention item all the while.
 */
function WaitsRow({ agent, requestIds }: { agent: Agent; requestIds: string[] }) {
  const review = useAppStore((s) => s.review);
  const { world } = useWorld();
  const detail = useAgent(agent.id);
  const first = detail.data?.pendingRequests.find((w) => requestIds.includes(w.requestId));
  const plan = first?.type === 'plan_review' && first.documentId;
  return (
    <LaterRow
      variant="bar"
      kind={first ? waitWords(first) : 'Waits'}
      // The kind and the words name one wait: the first put aside.
      words={first ? waitText(first, plan ? world.documents[plan]?.title : undefined) : undefined}
      onReview={() => requestIds.forEach((id) => review(id))}
    />
  );
}

/**
 * One line per running subagent: a state dot, its description, and what it
 * waits on. A subagent that has finished is not drawn — see `subagentsOf` in
 * `selectors/agents.ts`.
 *
 * A blocked subagent says so here rather than in the parent's stream, so the
 * ask sits beside the subagent that raised it. The decision itself is the
 * parent's — a subagent has no process, so the reply goes to the parent's
 * pipe. See `docs/dev/agent-daemon.md`, "A subagent's permission ask".
 */
function SubagentStrip({ agents }: { agents: Agent[] }) {
  return (
    <div className={styles.subagents} data-testid="subagent-strip">
      {agents.map((child) => (
        <PanelLink key={child.id} tab={sessionTab(child.id)} className={styles.subagent}>
          <span className={styles.dot} data-state={child.state} aria-hidden="true" />
          <span className={styles.subagentId}>{child.id}</span>
          <span className={`${styles.subagentDescription} truncate`} title={child.description}>
            {child.description}
          </span>
          {child.state.startsWith('awaiting-') && (
            <span
              className={`${styles.subagentWaiting} truncate`}
              data-testid="subagent-waiting"
              title={child.waitingOn || 'needs you'}
            >
              {child.waitingOn || 'needs you'}
            </span>
          )}
        </PanelLink>
      ))}
    </div>
  );
}

/** A shell has no stream of its own, so unlike a subagent it opens no tab. */
function BackgroundShellStrip({ tasks }: { tasks: BackgroundShell[] }) {
  return (
    <div className={styles.subagents} data-testid="background-shells">
      {tasks.map((task) => (
        <div key={task.id} className={styles.subagent}>
          <span className={styles.dot} data-state="background" aria-hidden="true" />
          <span className={`${styles.subagentDescription} truncate`} title={task.description}>
            {task.description}
          </span>
        </div>
      ))}
    </div>
  );
}

/**
 * The way back to a subagent that has finished, folded away. The strip is the
 * only route into a subagent's tab, so hiding a finished one outright would
 * strand its transcript.
 *
 * It stays folded and unadorned: an escape hatch does not compete with the
 * running work above it.
 */
function FinishedSubagents({ agents }: { agents: Agent[] }) {
  return (
    <details className={styles.finished} data-testid="finished-subagents">
      <summary>{agents.length} finished</summary>
      {agents.map((child) => (
        <PanelLink key={child.id} tab={sessionTab(child.id)} className={styles.subagent}>
          <span className={styles.subagentId}>{child.id}</span>
          <span className={`${styles.subagentDescription} truncate`} title={child.description}>
            {child.description}
          </span>
        </PanelLink>
      ))}
    </details>
  );
}

/**
 * `cobalt`, or `cobalt offline` while its link is down: the agent shows its
 * last known state then. `''` for an agent on the server's own host, named or not.
 */
function hostWords(host: string, remoteHosts: RemoteHostState[]): string {
  const known = remoteHosts.find((h) => h.name === host);
  // A host this server does not link to is its own name: the agent is local.
  if (!known) return '';
  return known.online ? host : `${host} offline`;
}
