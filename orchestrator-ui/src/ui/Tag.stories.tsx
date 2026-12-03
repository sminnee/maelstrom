import type { Story } from '@ladle/react';
import { Tag } from './Tag';

export default { title: 'UI / Tag' };

export const Tones: Story = () => (
  <div style={{ display: 'flex', gap: 'var(--u)', padding: 'var(--u-3)' }}>
    <Tag>in-progress</Tag>
    <Tag tone="attention">needs review</Tag>
    <Tag on>open</Tag>
  </div>
);
