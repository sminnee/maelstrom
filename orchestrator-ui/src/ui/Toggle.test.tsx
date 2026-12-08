import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Toggle } from './Toggle';

describe('Toggle', () => {
  it('is a switch named by its label, checked when on', () => {
    render(<Toggle label="Auto-merge" on onChange={() => undefined} />);
    expect(screen.getByRole('switch', { name: 'Auto-merge' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
  });

  it('calls onChange with the new value on a click', async () => {
    const onChange = vi.fn();
    render(<Toggle label="Jig" on={false} onChange={onChange} />);
    const toggle = screen.getByRole('switch', { name: 'Jig' });
    await userEvent.click(toggle);
    expect(onChange).toHaveBeenLastCalledWith(true);
  });

  it('keeps a hidden label as its name, and shows no word', () => {
    render(<Toggle label="On desk" hideLabel on={false} onChange={() => undefined} />);
    expect(screen.getByRole('switch', { name: 'On desk' })).toBeInTheDocument();
    expect(screen.getByText('On desk')).toHaveClass('srOnly');
  });
});
