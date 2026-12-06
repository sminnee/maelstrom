import type { Story } from '@ladle/react';
import { BranchRef } from './BranchRef';
import { CleanUpFlag } from './CleanUpFlag';
import { CommRef } from './CommRef';
import { PrRef } from './PrRef';
import { TaskId } from './TaskId';
import { WorktreeChip } from './WorktreeChip';
import { Tag } from '../Tag';

export default { title: 'UI / Metadata' };

const row = {
  display: 'flex',
  alignItems: 'center',
  gap: 'calc(var(--u) * 1.25)',
  color: 'var(--slate)',
  fontSize: 'var(--text-sm)',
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
      <Tag tone="attention">plan review</Tag>
      <span style={{ color: 'var(--seal-text)' }}>Needs your review</span>
      <PrRef pr={{ number: 118, url: '', state: '', draft: false }} />
      <CleanUpFlag kind="CI failed" />
      <CommRef codename="amber-otter" />
    </div>
  </div>
);
