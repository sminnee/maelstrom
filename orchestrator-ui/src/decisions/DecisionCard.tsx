import { useEffect, useId, useState } from 'react';
import { useAnswer, useApprove, useDeny, useInterrupt } from '../api/agents';
import type { PendingRequest } from '../api/agents';
import { useAgentStream } from '../live/useAgentStream';
import type { Agent } from '../protocol/entities';
import type { PlanReviewItem, TranscriptItem } from '../protocol/transcript';
import { documentTab, sessionTab } from '../selectors/tabs';
import { recentItems, type RecentItem } from '../selectors/transcript';
import { DecideRow } from '../session/cards/DecideRow';
import { decisionCall, type Decision } from '../session/cards/decision';
import { PermissionPrompt } from '../session/cards/PermissionPrompt';
import { DECLINE_REASON, QuestionPrompt } from '../session/cards/QuestionPrompt';
import { RecentItems } from '../session/RecentItems';
import { PanelLink } from '../shell/PanelLink';
import { useOpenPanelTab } from '../shell/useOpenPanelTab';
import { useAppStore } from '../store/store';
import { useDecisionWaits, type DecisionVariant as Variant } from './useDecisionWaits';
import { waitWords } from './waitWords';
import { AppButton } from '../ui/AppButton';
import { IconButton } from '../ui/IconButton';
import { useExpandableClamp } from '../ui/useExpandableClamp';
import cards from '../session/cards/cards.module.css';
import styles from './DecisionCard.module.css';

/**
 * The Decision for the first wait of an agent, then one row that names how many more wait and
 * their kinds. The expanded node, the session and the document tab render this. When the user
 * answers the first wait or puts it aside, the next one becomes the Decision. The waits come
 * from `useDecisionWaits`; the context before the wait comes from the transcript.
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
  /** How many of the agent's last messages and tool calls show before the wait. A phone shows one. */
  said?: number;
}) {
  const transcript = useAgentStream(agent.id);
  const [wait, ...more] = useDecisionWaits(agent, variant);
  if (!wait) return null;
  return (
    <OneDecision
      // A new wait is a new form: the answers typed for the last one do not carry over.
      key={wait.requestId}
      agent={agent}
      wait={wait}
      more={more}
      items={transcript.items}
      variant={variant}
      inDocumentId={inDocumentId}
      said={said}
    />
  );
}

/** The fold row: how many more waits there are, and their kinds. In Slate, with no button. */
function MoreWaits({ waits }: { waits: PendingRequest[] }) {
  const kinds = [...new Set(waits.map(waitWords))].join(', ');
  const count = waits.length === 1 ? '1 more wait' : `${waits.length} more waits`;
  return (
    <div className={styles.moreWaits} data-testid="more-waits">
      {count}: {kinds}
    </div>
  );
}

function OneDecision({
  agent,
  wait,
  more,
  items,
  variant,
  inDocumentId,
  said,
}: {
  agent: Agent;
  wait: PendingRequest;
  more: PendingRequest[];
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
  const before = recentItems(items, { before: requestId, count: said });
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
          <RecentItems items={before} className={styles.said} />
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
      {more.length > 0 && <MoreWaits waits={more} />}
      {variant === 'dock' && (
        <IconButton icon="close" label="Answer later" onClick={() => answerLater(requestId)} />
      )}
    </section>
  );
}

/**
 * The context before a wait: the last things the agent said or did.
 *
 * On the `block`, the expanded node card, the context explains the ask on sight. On the `dock`,
 * the band under a document, it is a control. The `session` draws it itself: the wait kind and
 * Answer later, then the last things the agent said or did, each on a rule.
 *
 * `recentItems` caps this at three items, but an item may be a whole message,
 * so three items can still fill the pane. Each surface bounds that differently:
 * the block clamps the rail to about ten lines, and the dock opens it as a sheet.
 *
 * Neither state is persisted, for the reason the panel's tabs and filters are
 * not: view state is not held. Unsent input is — see `docs/dev/orchestrator-ui.md`,
 * "Holding what was typed".
 */
function ContextRail({ items, variant }: { items: RecentItem[]; variant: Variant }) {
  return variant === 'dock' ? <DockedContext items={items} /> : <InlineContext items={items} />;
}

/**
 * The dock's context: a control, and a sheet it opens over the document.
 *
 * The sheet overlaps content it is not part of, so it earns a shadow under the
 * Overlap Test. Escape closes it, because anything that covers the page must
 * give the page back from the keyboard.
 */
function DockedContext({ items }: { items: RecentItem[] }) {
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
          <RecentItems items={items} />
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
function InlineContext({ items }: { items: RecentItem[] }) {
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
        <RecentItems items={items} />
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
