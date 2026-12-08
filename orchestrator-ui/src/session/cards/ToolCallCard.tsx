import { useMemo, useState } from 'react';
import type { ToolCallItem } from '../../protocol/transcript';
import { DiffBlock, HighlightedRows } from '../../ui/DiffRow';
import { Icon } from '../../ui/Icon';
import { editToDiffRows } from '../diffRows';
import { classifyToolCall, toolCallIcon, toolCallTitle } from '../toolCards';
import { BashCard } from './BashCard';
import { EditCard } from './EditCard';
import { ReadImage } from './ReadImage';
import styles from './cards.module.css';

/**
 * One tool call, folded for every kind. The summary line is an icon and the
 * command. A call that failed adds its result; a call that passed
 * says nothing more.
 */
export function ToolCallCard({ item }: { item: ToolCallItem }) {
  const kind = classifyToolCall(item);
  const title = toolCallTitle(item);
  // Opened once, kept: a read image is fetched on the first open only, and a
  // folded card fetches nothing.
  const [opened, setOpened] = useState(false);
  return (
    <details
      className={styles.tool}
      data-tool-kind={kind}
      data-status={item.status}
      onToggle={(e) => e.currentTarget.open && setOpened(true)}
    >
      <summary className={styles.toolHead}>
        <Icon name={toolCallIcon(item)} size={14} />
        <span className={`${styles.toolTitle} truncate`} title={rowTooltip(item, title)}>
          {title || item.tool}
        </span>
        {failed(item) && (
          <span className={`${styles.status} truncate`} data-testid="tool-result">
            {resultLine(item)}
          </span>
        )}
      </summary>
      <ToolBody item={item} kind={kind} />
      {opened && item.image && (
        <ReadImage
          image={item.image}
          path={typeof item.input.file_path === 'string' ? item.input.file_path : ''}
        />
      )}
    </details>
  );
}

/** A tool's input drawn the way its card draws it: the command, the diff, the content. */
export function ToolInput({ tool, input }: { tool: string; input: Record<string, unknown> }) {
  const item: ToolCallItem = {
    id: '',
    ts: '',
    type: 'tool_call',
    toolUseId: '',
    tool,
    input,
    status: 'pending',
  };
  // A permission has no summary row, so its Edit names the file above the diff.
  return <ToolBody item={item} kind={classifyToolCall(item)} pathLine />;
}

function ToolBody({
  item,
  kind,
  pathLine = false,
}: {
  item: ToolCallItem;
  kind: ReturnType<typeof classifyToolCall>;
  /** Draw the file path above an Edit's diff: the summary row names it otherwise. */
  pathLine?: boolean;
}) {
  const s = (v: unknown) => (typeof v === 'string' ? v : '');
  switch (kind) {
    case 'bash':
      return <BashCard command={s(item.input.command)} output={item.output} status={item.status} />;
    case 'edit':
      return (
        <div>
          <EditCard
            path={s(item.input.file_path)}
            oldString={s(item.input.old_string)}
            newString={s(item.input.new_string)}
            pathLine={pathLine}
          />
          <Failure item={item} />
        </div>
      );
    case 'write':
      return (
        <div>
          <WriteContent path={s(item.input.file_path)} content={s(item.input.content)} />
          <Failure item={item} />
        </div>
      );
    case 'read':
      return item.output ? <pre className={styles.code}>{item.output}</pre> : null;
    default:
      return <RawCall item={item} />;
  }
}

/** A Write's content, in the code colours of the file it writes. */
function WriteContent({ path, content }: { path: string; content: string }) {
  const rows = useMemo(() => editToDiffRows(content, content), [content]);
  return (
    <DiffBlock className={styles.diff}>
      <HighlightedRows rows={rows} path={path} />
    </DiffBlock>
  );
}

/** A tool with no card of its own: its input as JSON, and its output. */
function RawCall({ item }: { item: ToolCallItem }) {
  const input = useMemo(() => JSON.stringify(item.input, null, 2), [item.input]);
  return (
    <div>
      <pre className={styles.code}>{input}</pre>
      {item.output && <pre className={styles.code}>{item.output}</pre>}
    </div>
  );
}

const failed = (item: ToolCallItem) => item.status === 'error' || item.status === 'denied';

/** The row's tooltip: the tool, and the description a Bash call gives when its title is the command. */
function rowTooltip(item: ToolCallItem, title: string): string {
  const description = item.input.description;
  if (
    item.tool === 'Bash' &&
    typeof description === 'string' &&
    description &&
    description !== title
  )
    return `${item.tool} · ${description}`;
  return `${item.tool} · ${title}`;
}

/**
 * A failed call's result on the row. A denied call says "denied": its output is the
 * tool's reply to the refusal, which can read as success. Else the first line of output,
 * else the status.
 */
function resultLine(item: ToolCallItem): string {
  if (item.status === 'denied') return 'denied';
  const first = item.output?.trim().split('\n', 1)[0] ?? '';
  return first || item.status;
}

/** The tool result when the call did not succeed; a success needs no echo. */
function Failure({ item }: { item: ToolCallItem }) {
  if (!failed(item)) return null;
  return (
    <pre className={styles.output} data-error>
      {item.output}
    </pre>
  );
}
