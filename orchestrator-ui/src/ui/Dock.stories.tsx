import type { Story } from '@ladle/react';
import { AppButton } from './AppButton';
import { Dock } from './Dock';
import { Icon } from './Icon';
import { Menu } from './Menu';

export default { title: 'UI / Dock' };

const noop = () => undefined;

/** Two named actions, then a "more" menu. The main action is Seal only when it answers an
    attention item. */
export const PlanReview: Story = () => (
  <div style={{ width: 640, background: 'var(--panel)', borderRadius: 'var(--radius-box)' }}>
    <Dock
      note={
        <>
          <Icon name="doc" size={14} />
          <b>Plan</b> v2 waits on you
        </>
      }
    >
      <AppButton variant="quiet">Ask for changes</AppButton>
      <AppButton variant="primary">Approve</AppButton>
      <Menu
        label="More actions"
        groups={[{ items: [{ label: 'Open in a tab', onSelect: noop }] }]}
      />
    </Dock>
  </div>
);

export const NoAttention: Story = () => (
  <div style={{ width: 640, background: 'var(--panel)', borderRadius: 'var(--radius-box)' }}>
    <Dock note="3 comments">
      <AppButton variant="ink">Post</AppButton>
    </Dock>
  </div>
);
