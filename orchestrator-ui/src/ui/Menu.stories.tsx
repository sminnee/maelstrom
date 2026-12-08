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

/**
 * The stage menu's two columns. At 390px the second column goes below the first,
 * and a long document title ends in "…". At desktop width a column stops at 320px,
 * and a hover on a cut title shows it in full.
 */
export const StageColumns: Story = () => (
  <div style={{ display: 'flex', justifyContent: 'flex-end', padding: 'var(--u-3)' }}>
    <Menu
      label="More actions"
      columns
      groups={[
        {
          heading: 'open',
          items: [
            { label: 'Integration pipeline review 2026-12-08', icon: 'doc', onSelect: noop },
            {
              label: 'Verification of the mobile text truncation and column stacking fix',
              icon: 'doc',
              onSelect: noop,
            },
            { label: 'PR draft', icon: 'doc', onSelect: noop },
            { label: 'Open a terminal', icon: 'terminal', onSelect: noop },
          ],
        },
        {
          heading: 'env',
          items: [
            { label: 'Start', icon: 'play', onSelect: noop },
            { label: 'Stop', icon: 'stop', onSelect: noop },
          ],
        },
        {
          heading: 'branch',
          column: 2,
          items: [{ label: 'Sync', icon: 'sync', onSelect: noop }],
        },
        {
          heading: 'task',
          column: 2,
          items: [{ label: 'Edit', icon: 'edit', onSelect: noop }],
        },
        {
          heading: 'end the work',
          column: 2,
          items: [
            { label: 'Close', icon: 'close', onSelect: noop },
            { label: 'Keep the branch', sub: true, onSelect: noop },
            { label: 'Delete the branch', sub: true, onSelect: noop },
            {
              label: 'Trash',
              danger: true,
              disabled: true,
              detail: '2 other agents still running in charlie',
              onSelect: noop,
            },
          ],
        },
      ]}
    />
  </div>
);
