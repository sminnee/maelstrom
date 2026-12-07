import type { Story } from '@ladle/react';
import { IconButton } from './IconButton';
import { ICONS, type IconName } from './icons';
import { Icon } from './Icon';

export default { title: 'UI / IconButton and Icon' };

const wait = () => new Promise((resolve) => setTimeout(resolve, 1500));

export const Sizes: Story = () => (
  <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--u)', padding: 'var(--u-3)' }}>
    <IconButton label="More" icon="more" />
    <IconButton label="Sync, slowly" icon="sync" onClick={wait} />
    <IconButton label="Send" icon="send" size="large" />
    <IconButton label="Disabled" icon="close" disabled />
  </div>
);

/** The whole icon set, at the default 16 px. */
export const IconSet: Story = () => (
  <div
    style={{
      display: 'grid',
      gridTemplateColumns: 'repeat(6, 1fr)',
      gap: 'var(--u-2)',
      padding: 'var(--u-3)',
      fontSize: 'var(--text-small)',
    }}
  >
    {(Object.keys(ICONS) as IconName[]).map((name) => (
      <span key={name} style={{ display: 'flex', alignItems: 'center', gap: 'var(--u)' }}>
        <Icon name={name} />
        {name}
      </span>
    ))}
  </div>
);
