import { useEffect, useId, useState } from 'react';
import { useAgent, useAnswer, useApprove, useDeny, useInterrupt } from '../api/agents';
import type { PendingRequest } from '../api/agents';
import { useAgentStream } from '../live/useAgentStream';
import { Markdown } from '../markdown/Markdown';
import type { Agent } from '../protocol/entities';
import type { MessageItem, PlanReviewItem, TranscriptItem } from '../protocol/transcript';
import { documentTab, sessionTab } from '../selectors/tabs';
import { recentMessages } from '../selectors/transcript';
import { DecideRow } from '../session/cards/DecideRow';
import { decisionCall, type Decision } from '../session/cards/decision';
import { PermissionPrompt } from '../session/cards/PermissionPrompt';
import { DECLINE_REASON, QuestionPrompt } from '../session/cards/QuestionPrompt';
import { RecentMessages } from '../session/RecentMessages';
import { PanelLink } from '../shell/PanelLink';
import { useOpenPanelTab } from '../shell/useOpenPanelTab';
import { useAppStore } from '../store/store';
import { waitWords } from './waitWords';
import { AppButton } from '../ui/AppButton';
import { IconButton } from '../ui/IconButton';
import { useExpandableClamp } from '../ui/useExpandableClamp';
import cards from '../session/cards/cards.module.css';
import styles from './DecisionCard.module.css';

/**
 * Every decision an agent is waiting on, oldest first. Both the expanded node
 * and the document tab render this. The waits come from the agent's detail, so
 * they render with no transcript open; the context before each comes from the
 * transcript.
 *
 * An agent can be blocked on several at once — see `docs/dev/agent-daemon.md`,
 * "A subagent's permission ask" — and each is answered on its own.
 */
export function DecisionCard({
  agent,
  variant = 'block',
  inDocumentId,
  said = 3,
}: {
  agent: Agent;
  variant?: Variant;
  /** The document this is drawn in, so a link back to it can be dropped. */
  inDocumentId?: string;
  /** How many of the agent's last messages show before the wait. A phone shows one. */
  said?: number;
}) {
  const transcript = useAgentStream(agent.id);
  const detail = useAgent(agent.id);
  const later = useAppStore((s) => s.ui.later);
  const held = new Set(agent.pendingRequestIds);
  // In the session and the dock, a wait the user put aside folds to one row instead.
  const waits = (detail.data?.pendingRequests ?? []).filter(
    (w) => held.has(w.requestId) && !(variant !== 'block' && later.includes(w.requestId)),
  );
  if (waits.length === 0) return null;
  return (
    <>
      {waits.map((wait) => (
        <OneDecision
          key={wait.requestId}
          agent={agent}
          wait={wait}
          items={transcript.items}
          variant={variant}
          inDocumentId={inDocumentId}
          said={said}
        />
      ))}
    </>
  );
}

function OneDecision({
  agent,
  wait,
  items,
  variant,
  inDocumentId,
  said,
}: {
  agent: Agent;
  wait: PendingRequest;
  items: TranscriptItem[];
  variant: Variant;
  inDocumentId?: string;
  said: number;
}) {
  const approve = useApprove();
  const deny = useDeny();
  const answer = useAnswer();
  const interrupt = useInterrupt();
  const openPanelTab = useOpenPanelTab();
  const answerLater = useAppStore((s) => s.answerLater);
  const requestId = wait.requestId;
  const before = recentMessages(items, { before: requestId, count: said });
  const decide = async (decision: Decision, reason: string) => {
    const call = decisionCall(decision, reason);
    if (call.act === 'approve')
      return approve.mutateAsync({ agentId: agent.id, requestId, remember: call.remember });
    await deny.mutateAsync({ agentId: agent.id, requestId, reason: call.reason });
    if (decision !== 'ask') return;
    openPanelTab(sessionTab(agent.id));
  };

  return (
    <section
      className={styles.decision}
      data-testid="decision"
      data-kind={wait.type}
      data-variant={variant}
      // A ribbon suits a decision that is one act: approve, or deny with a
      // reason. A question is a multi-step form, so it keeps its card even in
      // the dock — laying its steps out across a band would break it.
      data-binary={wait.type === 'question' ? undefined : ''}
    >
      {variant === 'session' ? (
        <>
          <div className={styles.xHead}>
            <span className="eyebrow" data-needs>
              {waitWords(wait)}
            </span>
            <IconButton icon="close" label="Answer later" onClick={() => answerLater(requestId)} />
          </div>
          {before.map((m) => (
            <Markdown key={m.id} source={m.markdown} className={styles.said} />
          ))}
        </>
      ) : (
        before.length > 0 && <ContextRail items={before} variant={variant} />
      )}
      {wait.type === 'question' && (
        <QuestionPrompt
          item={wait}
          onAnswer={(answers) => answer.mutateAsync({ agentId: agent.id, requestId, answers })}
          onDecline={() => decide('deny', DECLINE_REASON)}
          onDeclineAndStop={() => interrupt.mutateAsync({ agentId: agent.id })}
        />
      )}
      {wait.type === 'permission_request' && <PermissionPrompt item={wait} onDecide={decide} />}
      {wait.type === 'plan_review' && (
        <PlanReview item={wait} onDecide={decide} inDocumentId={inDocumentId} />
      )}
      {variant === 'dock' && (
        <IconButton icon="close" label="Answer later" onClick={() => answerLater(requestId)} />
      )}
    </section>
  );
}

/**
 * Which surface the decision is drawn on. `block` is the expanded node card,
 * where the context explains the ask on sight. `dock` is the band under a
 * document, where the context is a control. `session` is the foot of a session,
 * in place of the composer: the wait kind and Answer later, then the last
 * things the agent said, each on a rule.
 */
type Variant = 'block' | 'dock' | 'session';

/**
 * The context before a wait: the last things the agent said.
 *
 * `recentMessages` caps this at three items, but an item may be a whole message,
 * so three items can still fill the pane. Each surface bounds that differently:
 * the block clamps the rail to about ten lines, and the dock opens it as a sheet.
 *
 * Neither state is persisted, for the reason the panel's tabs and filters are
 * not: view state is not held. Unsent input is — see `docs/dev/orchestrator-ui.md`,
 * "Holding what was typed".
 */
function ContextRail({ items, variant }: { items: MessageItem[]; variant: Variant }) {
  return variant === 'dock' ? <DockedContext items={items} /> : <InlineContext items={items} />;
}

/**
 * The dock's context: a control, and a sheet it opens over the document.
 *
 * The sheet overlaps content it is not part of, so it earns a shadow under the
 * Overlap Test. Escape closes it, because anything that covers the page must
 * give the page back from the keyboard.
 */
function DockedContext({ items }: { items: MessageItem[] }) {
  const [open, setOpen] = useState(false);
  const sheetId = useId();

  // On the document, not the button: the sheet scrolls and holds links, so the
  // reader can be focused inside it when they reach for Escape. Stop the event
  // there, or the panel and the card close on the same key.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  return (
    <div className={styles.docked}>
      <AppButton
        variant="quiet"
        className="nowrap"
        aria-expanded={open}
        aria-controls={sheetId}
        onClick={() => setOpen((was) => !was)}
      >
        Before this · {items.length}
      </AppButton>
      {open && (
        <div className={styles.sheet} id={sheetId} data-testid="decision-context">
          <RecentMessages items={items} />
        </div>
      )}
    </div>
  );
}

/**
 * The card's context: inline, open, and clamped.
 *
 * The clamp bounds the height of context the operator wants; folding the
 * `<details>` removes context they have already read. Distinct from expanding
 * the clamp, which `useExpandableClamp` owns.
 */
function InlineContext({ items }: { items: MessageItem[] }) {
  const { expanded, collapse, bodyProps } = useExpandableClamp([items]);

  return (
    <details
      className={styles.context}
      open
      data-testid="decision-context"
      // Folding it away resets the clamp, so re-opening gives the short rail
      // rather than whatever height it was left at.
      onToggle={(e) => !e.currentTarget.open && collapse()}
    >
      <summary className={styles.contextHead}>Before this</summary>
      <div className={styles.contextBody} {...bodyProps}>
        <RecentMessages items={items} />
      </div>
      {expanded && (
        <AppButton
          className={styles.more}
          variant="quiet"
          aria-controls={bodyProps.id}
          onClick={collapse}
        >
          Show less
        </AppButton>
      )}
    </details>
  );
}

function PlanReview({
  item,
  onDecide,
  inDocumentId,
}: {
  item: PlanReviewItem;
  onDecide: (decision: Decision, reason: string) => void | Promise<unknown>;
  inDocumentId?: string;
}) {
  // In the plan's own tab the link leads nowhere, and on a phone it pushed a
  // second copy of the screen the reader is already on.
  const link = item.documentId && item.documentId !== inDocumentId ? item.documentId : null;
  return (
    <div className={cards.prompt}>
      <div className={cards.qhead} data-role="prompt-head">
        Plan review
      </div>
      <div data-role="prompt-text" data-linked={link ? '' : undefined}>
        {link ? (
          <>
            The plan is ready. <PanelLink tab={documentTab(link)}>Read the plan</PanelLink>
          </>
        ) : (
          'The plan is ready.'
        )}
      </div>
      <DecideRow onDecide={onDecide} planReview />
    </div>
  );
}
