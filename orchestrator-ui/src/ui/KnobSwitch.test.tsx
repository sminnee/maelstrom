import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { KnobSwitch } from './KnobSwitch';

const OPTIONS = [
  { id: 'open', label: 'Open' },
  { id: 'all', label: 'All' },
] as const;

function Harness() {
  const [value, setValue] = useState<'open' | 'all'>('open');
  return <KnobSwitch label="Show" options={OPTIONS} value={value} onChange={setValue} />;
}

describe('KnobSwitch', () => {
  it('is a radio group with the chosen option checked', () => {
    render(<Harness />);
    expect(screen.getByRole('radiogroup', { name: 'Show' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Open' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'All' })).not.toBeChecked();
  });

  it('moves the choice and the focus with the arrow keys, round the ends', async () => {
    render(<Harness />);
    screen.getByRole('radio', { name: 'Open' }).focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(screen.getByRole('radio', { name: 'All' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'All' })).toHaveFocus();
    await userEvent.keyboard('{ArrowRight}');
    expect(screen.getByRole('radio', { name: 'Open' })).toBeChecked();
    await userEvent.keyboard('{ArrowLeft}');
    expect(screen.getByRole('radio', { name: 'All' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'All' })).toHaveFocus();
  });

  it('chooses an option on a click', async () => {
    render(<Harness />);
    await userEvent.click(screen.getByRole('radio', { name: 'All' }));
    expect(screen.getByRole('radio', { name: 'All' })).toBeChecked();
  });

  it('draws no knob for a null value, and leaves the tab stop on the first option', () => {
    render(<KnobSwitch label="Show" options={OPTIONS} value={null} onChange={() => {}} />);
    expect(screen.getByRole('radio', { name: 'Open' })).not.toBeChecked();
    expect(screen.getByRole('radio', { name: 'All' })).not.toBeChecked();
    expect(screen.getByRole('radio', { name: 'Open' })).toHaveAttribute('tabindex', '0');
  });
});
