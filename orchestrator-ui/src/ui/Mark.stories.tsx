import type { Story } from '@ladle/react';
import { Mark } from './Mark';

export default { title: 'UI / Mark' };

/** Each cut at the sizes that pick it, and the lockup. */
export const Cuts: Story = () => (
  <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--u-3)', padding: 'var(--u-3)' }}>
    <Mark size={16} />
    <Mark size={32} />
    <Mark size={64} />
    <Mark size={128} />
    <span style={{ fontSize: 'var(--text-title)' }}>
      <Mark size={32} lockup />
    </span>
  </div>
);
