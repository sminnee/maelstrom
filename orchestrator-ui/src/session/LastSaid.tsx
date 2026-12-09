import type { Agent } from '../protocol/entities';
import { ago, clockTime } from '../protocol/time';
import type { TranscriptItem } from '../protocol/transcript';
import { recentItems, type RecentItem } from '../selectors/transcript';
import { AppButton } from '../ui/AppButton';
import { useExpandableClamp } from '../ui/useExpandableClamp';
import { RecentItems } from './RecentItems';
import styles from './LastSaid.module.css';

/**
 * What an agent last said: its recent messages and tool calls, from its transcript, clamped.
 * A click on the body expands it, and "Show less" folds it back. Until the transcript arrives,
 * the agent's `lastMessage` stands in: it is one message, and the daemon cuts it short.
 */
export function LastSaid({
  agent,
  items,
  clock,
}: {
  agent: Agent;
  items: TranscriptItem[];
  clock: number;
}) {
  const recent = recentItems(items);
  const said: RecentItem[] =
    recent.length > 0
      ? recent
      : agent.lastMessage
        ? [
            {
              id: `${agent.id}-last`,
              ts: agent.lastMessageAt,
              type: 'message',
              role: 'assistant',
              markdown: agent.lastMessage,
            },
          ]
        : [];
  const { expanded, clamped, collapse, bodyProps } = useExpandableClamp([items, agent.lastMessage]);
  const age = ago(agent.lastMessageAt, clock);
  if (said.length === 0) return null;
  return (
    <div className={styles.lastSaid}>
      <div className={styles.head}>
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
      <div
        className={styles.body}
        data-testid="recent-messages"
        data-clamped={(clamped && !expanded) || undefined}
        {...bodyProps}
      >
        <RecentItems items={said} />
      </div>
      {expanded && (
        <AppButton
          className={styles.less}
          variant="quiet"
          aria-controls={bodyProps.id}
          onClick={collapse}
        >
          Show less
        </AppButton>
      )}
    </div>
  );
}
