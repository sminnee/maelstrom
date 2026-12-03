import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { NodeIcon, type NodeState, type NodeWaits } from './NodeIcon';

describe('NodeIcon', () => {
  it.each<[string, NodeState, boolean, NodeWaits | undefined, string, string, string]>([
    ['queued', 'queued', false, undefined, 'circle', 'slate', 'Queued'],
    ['working', 'working', false, undefined, 'circle', 'ink', 'Working'],
    ['stopped', 'stopped', false, undefined, 'circle', 'slate', 'Stopped'],
    ['built and stopped', 'stopped', true, undefined, 'square', 'ink', 'Built, stopped'],
    ['done', 'done', true, undefined, 'solid', 'slate', 'Done'],
    [
      'unanswered',
      'working',
      false,
      'unanswered',
      'circle',
      'ink',
      'Working, waits on your answer',
    ],
    [
      'attention',
      'working',
      true,
      'attention',
      'square',
      'ink',
      'Built, working, needs your attention',
    ],
  ])('draws a %s task', (_case, state, built, waits, shape, tone, name) => {
    render(<NodeIcon state={state} built={built} waits={waits} />);
    const icon = screen.getByRole('img', { name });
    expect(icon).toHaveAttribute('data-shape', shape);
    expect(icon).toHaveAttribute('data-tone', tone);
    if (waits) expect(icon).toHaveAttribute('data-waits', waits);
    else expect(icon).not.toHaveAttribute('data-waits');
  });

  it('is hidden from the accessibility tree when decorative', () => {
    render(<NodeIcon state="working" decorative />);
    expect(screen.queryByRole('img')).toBeNull();
  });
});
