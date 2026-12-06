import { useMemo, useState } from 'react';
import type { ToolCallItem } from '../../protocol/transcript';
import { Icon, type IconName } from '../../ui/Icon';
import { classifyToolCall, toolCallTitle } from '../toolCards';
import { BashCard } from './BashCard';
import { EditCard } from './EditCard';
import { ReadImage } from './ReadImage';
import styles from './cards.module.css';

/** The icon of each kind of call. Each kind with no icon of its own is a terminal. */
const KIND_ICON: Partial<Record<ReturnType<typeof classifyToolCall>, IconName>> = {
  edit: 'edit',
  write: 'file',
  read: 'doc',
};

/**
 * One tool call, folded for every kind. The summary line is an icon and the
 * command. A call that failed adds its result, in Seal; a call that passed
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
        <Icon name={KIND_ICON[kind] ?? 'terminal'} size={14} />
        <span className={`${styles.toolTitle} truncate`} title={`${item.tool} · ${title}`}>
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
  return <ToolBody item={item} kind={classifyToolCall(item)} />;
}

function ToolBody({
  item,
  kind,
}: {
  item: ToolCallItem;
  kind: ReturnType<typeof classifyToolCall>;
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
          />
          <Failure item={item} />
        </div>
      );
    case 'write':
      return (
        <div>
          <pre className={styles.code}>{s(item.input.content)}</pre>
          <Failure item={item} />
        </div>
      );
    case 'read':
      return item.output ? <pre className={styles.code}>{item.output}</pre> : null;
    default:
      return <RawCall item={item} />;
  }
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

/** A failed call's result on the row: its first line of output, else its status. */
function resultLine(item: ToolCallItem): string {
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
