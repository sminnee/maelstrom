import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DecideRow } from './DecideRow';

function precedes(a: Element, b: Element) {
  return Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
}

const field = () => screen.getByRole('textbox', { name: 'Deny reason' });

describe('DecideRow', () => {
  // DOM order is the tab order, and it must match what the eye reads.
  it('puts Approve, then Deny, then the field under them', () => {
    render(<DecideRow onDecide={vi.fn()} />);
    const approve = screen.getByRole('button', { name: 'Approve' });
    const deny = screen.getByRole('button', { name: 'Deny' });
    expect(precedes(approve, deny)).toBe(true);
    expect(precedes(deny, field())).toBe(true);
  });

  it('denies with no reason while the field is empty', async () => {
    const onDecide = vi.fn();
    render(<DecideRow onDecide={onDecide} />);
    await userEvent.click(screen.getByRole('button', { name: 'Deny' }));
    expect(onDecide).toHaveBeenCalledWith('deny', '');
  });

  it('sends remember from its labelled button, and hides it while the field holds text', async () => {
    const onDecide = vi.fn();
    render(<DecideRow onDecide={onDecide} remember="Always allow `npm test`" />);
    await userEvent.click(screen.getByRole('button', { name: 'Always allow `npm test`' }));
    expect(onDecide).toHaveBeenCalledWith('remember', '');

    await userEvent.type(field(), 'too risky');
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Approve', 'Deny']);
  });

  it('counts whitespace as no comment', async () => {
    const onDecide = vi.fn();
    render(<DecideRow onDecide={onDecide} />);

    await userEvent.type(field(), '   ');
    await userEvent.click(screen.getByRole('button', { name: 'Approve' }));

    expect(onDecide).toHaveBeenCalledWith('approve', '');
  });

  it('sends the reason trimmed', async () => {
    const onDecide = vi.fn();
    render(<DecideRow onDecide={onDecide} />);

    await userEvent.type(field(), '  too risky  ');
    await userEvent.click(screen.getByRole('button', { name: 'Deny' }));

    expect(onDecide).toHaveBeenCalledWith('deny', 'too risky');
  });

  it('keeps the line breaks of a reason over several lines', async () => {
    const onDecide = vi.fn();
    render(<DecideRow onDecide={onDecide} />);

    await userEvent.type(field(), 'too risky{Enter}try a dry run');
    await userEvent.click(screen.getByRole('button', { name: 'Deny' }));

    expect(onDecide).toHaveBeenCalledWith('deny', 'too risky\ntry a dry run');
  });

  it('takes no act with no handler', async () => {
    render(<DecideRow />);
    expect(screen.getByRole('button', { name: 'Approve' })).toBeDisabled();

    await userEvent.type(field(), 'too risky');
    expect(screen.getByRole('button', { name: 'Deny' })).toBeDisabled();
  });

  describe('on a plan review', () => {
    const planField = () => screen.getByRole('textbox', { name: 'Change or question' });

    it('offers Approve and Change while the field is empty', () => {
      render(<DecideRow onDecide={vi.fn()} planReview />);
      expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual([
        'Approve',
        'Change',
      ]);
    });

    it('adds Ask for a comment', async () => {
      render(<DecideRow onDecide={vi.fn()} planReview />);
      await userEvent.type(planField(), 'why?');
      expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual([
        'Approve',
        'Change',
        'Ask',
      ]);
    });

    it('sends Ask as ask and Change as deny, each trimmed', async () => {
      const onDecide = vi.fn();
      render(<DecideRow onDecide={onDecide} planReview />);
      await userEvent.type(planField(), '  why two stores?  ');
      await userEvent.click(screen.getByRole('button', { name: 'Ask' }));
      await userEvent.click(screen.getByRole('button', { name: 'Change' }));
      expect(onDecide.mock.calls).toEqual([
        ['ask', 'why two stores?'],
        ['deny', 'why two stores?'],
      ]);
    });
  });

  // The dock lays a band out by this hook, from a stylesheet in another
  // directory. Renaming it here would silently return both docked routes to
  // their card shape.
  it('marks the row for the surface it is drawn on', () => {
    const { container } = render(<DecideRow onDecide={vi.fn()} />);
    expect(container.querySelector('[data-role="prompt-actions"]')).toBeInTheDocument();
  });
});
