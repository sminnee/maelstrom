import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { PrChip } from './PrChip';
import type { PrReading } from '../selectors/cardPr';

const withPr = (over: Partial<PrReading> = {}): PrReading => ({
  number: 118,
  url: 'https://github.com/acme/northwind/pull/118',
  state: 'ready',
  draft: false,
  ...over,
});

describe('PrChip', () => {
  it('draws nothing where there is no PR', () => {
    const { container } = render(<PrChip />);
    expect(container).toBeEmptyDOMElement();
  });

  it('names the PR and its state, so colour is never the only channel', () => {
    render(<PrChip pr={withPr()} />);
    expect(screen.getByRole('link', { name: 'PR #118, ready to merge' })).toBeInTheDocument();
  });

  it('opens the PR it names', () => {
    render(<PrChip pr={withPr()} />);
    expect(screen.getByRole('link', { name: /PR #118/ })).toHaveAttribute(
      'href',
      'https://github.com/acme/northwind/pull/118',
    );
  });

  it('reads a draft as a draft, whatever its checks are doing', () => {
    render(<PrChip pr={withPr({ state: 'ci-failed', draft: true })} />);
    expect(screen.getByRole('link', { name: 'PR #118, draft' })).toBeInTheDocument();
  });

  it('is text, not a dead link, when the repo has no browse URL', () => {
    render(<PrChip pr={withPr({ url: '' })} />);
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByLabelText('PR #118, ready to merge')).toBeInTheDocument();
  });

  it('names a PR with no state by its number alone', () => {
    // A registered PR the worktree no longer reads: its state is unknown.
    render(<PrChip pr={withPr({ state: '' })} />);
    expect(screen.getByRole('link', { name: 'PR #118' })).toBeInTheDocument();
  });
});

describe('PrChip inside a clickable row', () => {
  it('drops its link where the row is already a button: an anchor may not nest in one', () => {
    // `DeckRow` wraps its meta line in a `<button>`, and interactive content
    // inside a button is invalid HTML with undefined focus behaviour.
    render(<PrChip pr={withPr()} link={false} />);
    expect(screen.queryByRole('link')).toBeNull();
    // The reading survives: only the anchor goes.
    expect(screen.getByLabelText('PR #118, ready to merge')).toBeInTheDocument();
  });
});
