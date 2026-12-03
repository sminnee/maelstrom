import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Menu } from './Menu';

describe('Menu', () => {
  it('calls the picked item and closes', async () => {
    const sync = vi.fn();
    render(
      <Menu
        label="More actions"
        groups={[
          { heading: 'worktree', items: [{ label: 'Sync', icon: 'sync', onSelect: sync }] },
          { heading: 'task', items: [{ label: 'Edit', onSelect: vi.fn() }] },
        ]}
      />,
    );
    const trigger = screen.getByRole('button', { name: 'More actions' });
    await userEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('group', { name: 'worktree' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('menuitem', { name: 'Sync' }));
    expect(sync).toHaveBeenCalledOnce();
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
  });
});
