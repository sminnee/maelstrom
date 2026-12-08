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

  it('asks the confirm question first, and runs the item only on its answer', async () => {
    const trash = vi.fn();
    render(
      <Menu
        label="More actions"
        groups={[
          {
            items: [
              {
                label: 'Trash',
                onSelect: trash,
                confirm: { question: 'Trash golf?', confirm: 'Trash it' },
              },
            ],
          },
        ]}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'More actions' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Trash' }));
    expect(screen.getByRole('alertdialog', { name: 'Trash golf?' })).toBeInTheDocument();
    expect(trash).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Trash it' }));
    expect(trash).toHaveBeenCalledOnce();
  });

  it('holds the menu open in the processing state until the promise settles', async () => {
    let resolve!: () => void;
    const close = () => new Promise<void>((r) => (resolve = r));
    render(
      <Menu
        label="More actions"
        groups={[{ items: [{ label: 'Close', processing: 'Closing…', onSelect: close }] }]}
      />,
    );
    const trigger = screen.getByRole('button', { name: 'More actions' });
    await userEvent.click(trigger);
    await userEvent.click(screen.getByRole('menuitem', { name: 'Close' }));
    expect(screen.getByRole('menuitem', { name: 'Close' })).toHaveTextContent('Closing…');
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    resolve();
    await vi.waitFor(() => expect(trigger).toHaveAttribute('aria-expanded', 'false'));
  });

  it('shows the full label on hover, and the error of a failed run in its place', async () => {
    const label = 'Integration pipeline review 2026-12-08, the long title of a document';
    render(
      <Menu
        label="More actions"
        groups={[{ items: [{ label, onSelect: () => Promise.reject(new Error('No agent')) }] }]}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'More actions' }));
    const item = screen.getByRole('menuitem', { name: label });
    expect(item).toHaveAttribute('title', label);
    await userEvent.click(item);
    await vi.waitFor(() => expect(item).toHaveAttribute('title', 'No agent'));
  });
});
