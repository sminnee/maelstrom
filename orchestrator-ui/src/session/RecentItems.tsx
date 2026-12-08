import { Markdown } from '../markdown/Markdown';
import type { RecentItem } from '../selectors/transcript';
import { Icon } from '../ui/Icon';
import { toolCallIcon, toolCallTitle } from './toolCards';
import styles from './RecentItems.module.css';

/**
 * Draws the items only: a message as quiet prose, a tool call as one mono row, the tool's icon
 * then its command, as the transcript's folded row names it. Each surface supplies the box
 * around them, because each bounds the height in its own way. `className` adds the surface's
 * own look to each item, and takes the place of the message's own.
 */
export function RecentItems({ items, className }: { items: RecentItem[]; className?: string }) {
  return items.map((item) =>
    item.type === 'tool_call' ? (
      <div
        key={item.id}
        className={`${styles.call} ${className ?? ''}`}
        data-testid="recent-call"
        title={item.tool}
      >
        <Icon name={toolCallIcon(item)} size={12} />
        <span className="truncate">{toolCallTitle(item) || item.tool}</span>
      </div>
    ) : (
      <Markdown key={item.id} source={item.markdown} className={className ?? styles.said} />
    ),
  );
}
