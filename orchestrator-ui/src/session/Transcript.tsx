import { memo } from 'react';
import { attentionSegments, Markdown } from '../markdown/Markdown';
import type { TranscriptItem } from '../protocol/transcript';
import { clockTime } from '../protocol/time';
import { contextFigure, contextSize } from '../protocol/tokens';
import { documentTab } from '../selectors/tabs';
import { PanelLink } from '../shell/PanelLink';
import { AgentMessage } from './cards/AgentMessage';
import { BashCard } from './cards/BashCard';
import { askedQuestion, type Decision } from './cards/decision';
import { PermissionPrompt } from './cards/PermissionPrompt';
import { QuestionPrompt } from './cards/QuestionPrompt';
import { ResultLine } from './cards/ResultLine';
import { ToolCallCard } from './cards/ToolCallCard';
import { classifyToolCall } from './toolCards';
import cards from './cards/cards.module.css';
import { AppButton } from '../ui/AppButton';
import { CardBoundary } from '../ui/CardBoundary';
import { useNow } from '../ui/useNow';
import styles from './Transcript.module.css';

export interface TranscriptHandlers {
  onAnswer?: (requestId: string, answers: Record<string, string>) => void | Promise<unknown>;
  onDecline?: (requestId: string) => Promise<unknown>;
  onDeclineAndStop?: () => Promise<unknown>;
  onDecide?: (requestId: string, decision: Decision, reason: string) => void | Promise<unknown>;
}

/**
 * Which register an item draws in.
 *
 * `machinery` is anything the operator scans past: a tool call, a skill, a
 * carried-over summary, a raw event, a note the session makes about itself —
 * and an agent message that is nothing but working detail.
 *
 * That last case is why this reads the markdown and not only the type. A
 * message whose every segment is `<user-attention low>` is machinery by the
 * agent's own marking. A mixed message leads with prose and stays prose, so a
 * card still has exactly one register.
 *
 * The spacing rule and the card chrome both need this, and deriving it twice is
 * how they drift: a shell item drew `BashCard` while the CSS read its item type
 * and spaced it as prose. One value, read by both.
 */
function registerOf(item: TranscriptItem): 'machinery' | 'prose' {
  switch (item.type) {
    case 'tool_call':
    case 'raw_event':
    case 'skill':
    case 'compact_summary':
    case 'compact':
    case 'system':
    case 'gap':
    case 'task_notification':
    case 'external_event':
    case 'milestone':
      return 'machinery';
    case 'message': {
      // `registerOf` runs outside `CardBoundary`, ahead of the card that
      // would otherwise catch a malformed item, so it must not throw on one.
      if (typeof item.markdown !== 'string') return 'prose';
      const segments = attentionSegments(item.markdown);
      return segments.length > 0 && segments.every((s) => s.attention === 'low')
        ? 'machinery'
        : 'prose';
    }
    default:
      return 'prose';
  }
}

/**
 * Whether an item draws nothing at all.
 *
 * The wait item that follows renders this prompt in full. An empty wrapper
 * would still take a gap slot, so the item takes no row — and no gutter mark.
 * A live wait draws no row either: the Decision at the session's foot answers
 * it. One predicate, because the render loop and {@link gutterMarks} must
 * agree: a skipped item that still claimed a mark would print a time on no row.
 */
function drawsNothing(item: TranscriptItem, live: readonly string[]): boolean {
  if ('requestId' in item && live.includes(item.requestId)) return true;
  return item.type === 'tool_call' && classifyToolCall(item) === 'wait';
}

/** No handlers: one object, so a row's memo sees no change. */
const NO_HANDLERS: TranscriptHandlers = {};

/** The rich transcript: one card per item, in order. */
export function Transcript({
  items,
  truncatedBefore,
  handlers = NO_HANDLERS,
  deferredRequestIds = [],
  liveRequestIds = [],
  hiddenCount = 0,
  revealSize,
  onShowMore,
}: {
  items: TranscriptItem[];
  truncatedBefore: boolean;
  handlers?: TranscriptHandlers;
  /** Asks whose prompt the canvas owns; the transcript echoes them read-only. */
  deferredRequestIds?: readonly string[];
  /** Asks the session's foot holds, as a Decision or in the waits row: no row here. */
  liveRequestIds?: readonly string[];
  /**
   * Events above `items` that the session tab holds back, so the button can
   * say how many a click reveals.
   */
  hiddenCount?: number;
  /** How many a click reveals, so the button can promise only what it does. */
  revealSize?: number;
  onShowMore?: () => void;
}) {
  const now = useNow();
  const marks = gutterMarks(items, now, liveRequestIds);
  return (
    <div className={styles.transcript}>
      {truncatedBefore && <div className={styles.note}>Earlier events were not kept.</div>}
      {hiddenCount > 0 && (
        <AppButton variant="quiet" className={styles.showMore} onClick={onShowMore}>
          Show {Math.min(revealSize ?? hiddenCount, hiddenCount)} earlier events
        </AppButton>
      )}
      {items.map((item) => {
        if (drawsNothing(item, liveRequestIds)) return null;
        const deferred = 'requestId' in item && deferredRequestIds.includes(item.requestId);
        return (
          <TranscriptRow
            key={item.id}
            item={item}
            mark={marks.get(item.id) ?? ''}
            deferred={deferred}
            handlers={handlers}
          />
        );
      })}
    </div>
  );
}

/**
 * One row. Memoised: the reducer keeps the object of an item that did not
 * change, so an append draws the new row and leaves the others alone.
 */
const TranscriptRow = memo(function TranscriptRow({
  item,
  mark,
  deferred,
  handlers,
}: {
  item: TranscriptItem;
  mark: string;
  deferred: boolean;
  handlers: TranscriptHandlers;
}) {
  return (
    <div
      className={styles.card}
      data-testid="transcript-card"
      data-item-type={item.type}
      data-register={registerOf(item)}
    >
      <span className={styles.gutter}>
        {mark && (
          <time className={styles.time} data-testid="item-time" dateTime={item.ts}>
            {mark}
          </time>
        )}
      </span>
      <CardBoundary>
        {deferred ? <DeferredWait item={item} /> : <Card item={item} handlers={handlers} />}
      </CardBoundary>
    </div>
  );
});

/**
 * The time to print beside each item, by item id.
 *
 * A mark only where time moved is what makes the column a timeline: printed on
 * every item it is wallpaper, and the eye stops reading it.
 *
 * Computed over the drawn window, not the whole session. The first visible item
 * therefore takes a mark whenever it carries a readable time, where in the full
 * list it might have repeated the one above it. That also keeps the pass
 * O(window) on every 30s tick.
 */
function gutterMarks(
  items: TranscriptItem[],
  now: number,
  live: readonly string[],
): Map<string, string> {
  const marks = new Map<string, string>();
  let printed = '';
  for (const item of items) {
    if (drawsNothing(item, live)) continue;
    const at = clockTime(item.ts, now);
    if (!at || at === printed) continue;
    marks.set(item.id, at);
    printed = at;
  }
  return marks;
}

/**
 * A wait the expanded card is answering. The panel reads, so this says what the
 * agent asked and where the answer goes, and carries no controls of its own.
 */
function DeferredWait({ item }: { item: TranscriptItem }) {
  const asked =
    item.type === 'question'
      ? (item.questions[0]?.question ?? 'A question')
      : item.type === 'permission_request'
        ? `Permission: ${item.tool}`
        : 'A plan is ready for review';
  return (
    <div className={styles.deferred} data-testid="deferred-wait">
      <span className={styles.deferredAsk}>{asked}</span>
      <span className={`${styles.deferredWhere} truncate`}>Answering on the canvas</span>
    </div>
  );
}

function Card({ item, handlers }: { item: TranscriptItem; handlers: TranscriptHandlers }) {
  const { onDecline } = handlers;
  switch (item.type) {
    case 'message':
      return <AgentMessage item={item} />;
    case 'tool_call':
      return <ToolCallCard item={item} />;
    case 'question':
      return (
        <QuestionPrompt
          item={item}
          onAnswer={handlers.onAnswer ? (a) => handlers.onAnswer?.(item.requestId, a) : undefined}
          onDecline={onDecline && (() => onDecline(item.requestId))}
          onDeclineAndStop={handlers.onDeclineAndStop}
        />
      );
    case 'permission_request':
      return (
        <PermissionPrompt
          item={item}
          onDecide={
            handlers.onDecide
              ? (d, reason) => handlers.onDecide?.(item.requestId, d, reason)
              : undefined
          }
        />
      );
    case 'plan_review': {
      const documentId = item.documentId;
      const asked = askedQuestion(item.reason);
      return (
        <div
          className={styles.plan}
          data-decision={item.decision}
          data-stale={item.stale || undefined}
        >
          <span>Plan review</span>
          {documentId && <PanelLink tab={documentTab(documentId)}>Plan</PanelLink>}
          <span className={styles.decision}>
            {asked !== null
              ? 'asked'
              : (item.decision ?? (item.stale ? 'no longer pending' : 'awaiting review'))}
          </span>
          {item.reason && (
            // The operator's words, so they take the operator's wash.
            <div className={`${styles.reason} ${cards.settled}`} data-testid="plan-reason">
              <span className="srOnly">you</span>
              {asked ?? item.reason}
            </div>
          )}
        </div>
      );
    }
    case 'turn_result':
      return <ResultLine item={item} />;
    case 'compact':
      // A rule here where the tool row has none — see
      // `docs/dev/orchestrator-ui.md` for why the two differ.
      return (
        <div className={styles.compact} data-testid="compact">
          <span className="truncate">
            compacted
            {/* The unit lands once, on the figure it ends on. A boundary that
                reported no counts says only that it happened. */}
            {item.preTokens > 0 && (
              <>
                {' · '}
                {contextFigure(item.preTokens)} → {contextSize(item.postTokens) || '0 ctx'}
              </>
            )}
          </span>
        </div>
      );
    case 'milestone':
      // The `.compact` idiom, coloured.
      return (
        <div className={styles.milestone} data-testid="milestone" data-recognised={item.recognised}>
          <span className="truncate">
            <span className={styles.milestoneName}>{item.name}</span>
            {!item.recognised && ' (?)'}
            {item.deltaTokens > 0 && ` · ${contextFigure(item.deltaTokens)}`}
            {item.costDelta > 0 && ` · $${item.costDelta.toFixed(2)}`}
          </span>
        </div>
      );
    case 'system':
      return (
        <div className={styles.system}>
          session {item.sessionId.slice(0, 8)} · {item.model}
        </div>
      );
    case 'error':
      return <div className={styles.error}>{item.message}</div>;
    case 'gap':
      return (
        <div className={styles.note} data-testid="gap">
          {item.droppedEvents} earlier events were dropped here.
        </div>
      );
    case 'shell':
      // Not a Bash call. `CONTEXT.md` keeps the two apart: this is context the
      // host injected on the operator's behalf, so it reads as something they
      // did rather than sinking into the agent's ledger.
      return (
        <div className={cards.shell} data-testid="shell">
          <div className={cards.shellHead}>you ran</div>
          <BashCard command={item.command} output={item.output} status={item.status} />
        </div>
      );
    case 'skill':
      return (
        <details className={styles.skill} data-testid="skill">
          <summary className={styles.skillHead}>
            <span className={styles.skillLabel}>skill</span>
            <span className={`${styles.skillName} truncate`} title={item.skill}>
              {item.skill}
            </span>
          </summary>
          <Markdown source={item.markdown} />
        </details>
      );
    case 'compact_summary':
      // The same fold as a skill, and for the same reason: a long body the
      // harness wrote, which would otherwise read as something the operator
      // typed. It shares the chrome rather than restating it.
      return (
        <details className={styles.skill} data-testid="compact-summary">
          <summary className={styles.skillHead}>
            <span className={styles.skillLabel}>carried over</span>
          </summary>
          <Markdown source={item.markdown} />
        </details>
      );
    case 'task_notification':
      // The `.note` register: the session reporting on itself rather than
      // anything the operator said.
      return (
        <div className={styles.note} data-testid="task-notification">
          {item.status}
          {item.summary && ` · ${item.summary}`}
        </div>
      );
    case 'external_event':
      // Not folded: change comments and requested changes are the user's own
      // words, and the agent acts on every one.
      return (
        <div className={styles.externalEvent} data-testid="external-event">
          <div className={styles.skillHead}>
            <span className={styles.skillLabel}>
              {item.source} · {item.eventType}
            </span>
          </div>
          <div className={styles.externalEventBody}>
            <Markdown source={item.markdown} />
          </div>
        </div>
      );
    case 'raw_event':
      return (
        <details className={styles.rawEvent} data-testid="raw-event">
          <summary className={styles.rawEventHead}>Codex · {item.method || 'event'}</summary>
          <pre className={styles.rawJson}>{JSON.stringify(item.params, null, 2)}</pre>
        </details>
      );
  }
}
