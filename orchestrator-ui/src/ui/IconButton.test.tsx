import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { IconButton } from './IconButton';

describe('IconButton', () => {
  it('is named by its label, which is also its title, and hides its icon', () => {
    render(<IconButton label="Close" icon="close" />);
    const button = screen.getByRole('button', { name: 'Close' });
    expect(button).toHaveAttribute('title', 'Close');
    expect(button.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
  });

  it('runs its handler on a click, and puts a failure in its title', async () => {
    const onClick = vi.fn(() => Promise.reject(new Error('offline')));
    render(<IconButton label="Sync" icon="sync" onClick={onClick} />);
    await userEvent.click(screen.getByRole('button', { name: 'Sync' }));
    expect(onClick).toHaveBeenCalledOnce();
    expect(await screen.findByTitle('Sync: offline')).toBeInTheDocument();
  });
});
