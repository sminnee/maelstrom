import type { Story } from '@ladle/react';
import { BranchRef } from './BranchRef';
import { CleanUpFlag } from './CleanUpFlag';
import { CommRef } from './CommRef';
import { PrRef } from './PrRef';
import { StatusState } from './StatusState';
import { TaskId } from './TaskId';
import { WorktreeChip } from './WorktreeChip';

export default { title: 'UI / Metadata' };

const row = {
  display: 'flex',
  alignItems: 'center',
  gap: 'calc(var(--u) * 1.25)',
  color: 'var(--slate)',
  fontSize: 'var(--text-small)',
} as const;

/** Each kind of fact, then the facts row of a live node. */
export const Key: Story = () => (
  <div style={{ display: 'grid', gap: 'var(--u-2)', padding: 'var(--u-3)', width: 520 }}>
    <div style={row}>
      <TaskId id="zcxi.1" />
      <WorktreeChip name="golf" />
      <WorktreeChip name="alpha" host="studio" />
    </div>
    <div style={{ ...row, maxWidth: 200 }}>
      <BranchRef branch="feat/maelstrom-desk-mockup" />
    </div>
    <div style={row}>
      <PrRef pr={{ number: 118, url: 'https://github.com', state: 'ready', draft: false }} />
      <CommRef codename="amber-otter" />
      <CleanUpFlag kind="Conflict" />
      <CleanUpFlag kind="CI failed" iconOnly />
    </div>
    <div style={row}>
      <StatusState status="in-progress" words="Needs your review" needsYou />
      <PrRef pr={{ number: 118, url: '', state: '', draft: false }} />
      <CleanUpFlag kind="CI failed" />
      <CommRef codename="amber-otter" />
    </div>
  </div>
);

/** The task id of an expanded card: a toggle of the Search, off and on. */
export const TaskIdToggle: Story = () => (
  <div style={{ ...row, padding: 'var(--u-3)' }}>
    <TaskId id="zcxi" onToggle={() => {}} />
    <TaskId id="zcxi" pressed onToggle={() => {}} />
  </div>
);

/** The status and state column of the task list: a quiet task, a working one, an attention item. */
export const StatusAndState: Story = () => (
  <div style={{ display: 'grid', gap: 'var(--u)', padding: 'var(--u-3)', width: 320 }}>
    <StatusState status="todo" />
    <StatusState status="in-progress" words="Working" />
    <StatusState status="built" words="Awaiting merge" />
    <StatusState status="in-progress" words="Plan review" needsYou />
  </div>
);
