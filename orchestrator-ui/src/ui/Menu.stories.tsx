import type { Story } from '@ladle/react';
import { Menu } from './Menu';

export default { title: 'UI / Menu' };

const noop = () => undefined;

export const MoreMenu: Story = () => (
  <div style={{ display: 'flex', justifyContent: 'flex-end', padding: 'var(--u-3)' }}>
    <Menu
      label="More actions"
      groups={[
        {
          heading: 'worktree',
          items: [
            { label: 'Sync', icon: 'sync', onSelect: noop },
            { label: 'Open a terminal', icon: 'terminal', onSelect: noop },
          ],
        },
        {
          heading: 'task',
          items: [
            { label: 'Edit', icon: 'edit', onSelect: noop },
            { label: 'Stop', icon: 'stop', onSelect: noop },
          ],
        },
        {
          heading: 'close',
          items: [
            {
              label: 'Close',
              processing: 'Closing…',
              onSelect: () => new Promise((r) => setTimeout(r, 2000)),
            },
            {
              label: 'Trash',
              confirm: { question: 'Trash feat/orders? Its PR closes.', confirm: 'Trash it' },
              onSelect: noop,
            },
            {
              label: 'Delete',
              disabled: true,
              detail: '1 other agent still uses golf',
              onSelect: noop,
            },
          ],
        },
      ]}
    />
  </div>
);
