import type { RequestId } from '../protocol/ids';
import type { MessageItem, ToolCallItem, TranscriptItem } from '../protocol/transcript';
import { classifyToolCall } from '../session/toolCards';

/** One thing the agent said or did: a finished message or a tool call. */
export type RecentItem = MessageItem | ToolCallItem;

/**
 * The last `count` things the agent said or did (three by default), in order: its messages of
 * any rank and its tool calls. Not what the user said. No partial message: only the session tab
 * draws one. No call that raises a wait, such as `AskUserQuestion`: the wait's prompt says it.
 *
 * `before` names a wait, and the list then stops at it. The call just before the wait is the
 * call the wait asks about, which the prompt shows, so it is left out too. Empty when no item
 * carries that request.
 */
export function recentItems(
  items: TranscriptItem[],
  { before, count = 3 }: { before?: RequestId; count?: number } = {},
): RecentItem[] {
  let end =
    before === undefined
      ? items.length
      : items.findIndex((i) => 'requestId' in i && i.requestId === before);
  if (before !== undefined && items[end - 1]?.type === 'tool_call') end -= 1;
  return items
    .slice(0, Math.max(end, 0))
    .filter(
      (i): i is RecentItem =>
        (i.type === 'tool_call' && classifyToolCall(i) !== 'wait') ||
        (i.type === 'message' && i.role === 'assistant' && !i.partial),
    )
    .slice(-count);
}

/**
 * Whether the expanded card answers this wait, so the panel must not.
 * One request has one live prompt — see `docs/dev/orchestrator-ui.md`.
 *
 * Both ids are node ids: a task node draws under its task id, a free agent
 * under its own, so an agent with no task still matches its card.
 */
export function answeredOnCanvas(expandedNodeId: string | null, waitingNodeId: string): boolean {
  return expandedNodeId !== null && expandedNodeId === waitingNodeId;
}
