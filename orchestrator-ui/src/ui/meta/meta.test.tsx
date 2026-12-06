import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { BranchRef } from './BranchRef';
import { CleanUpFlag } from './CleanUpFlag';
import { PrRef } from './PrRef';

describe('the metadata parts', () => {
  it('gives a branch its whole name as the title', () => {
    render(<BranchRef branch="feat/maelstrom-desk-mockup" />);
    expect(screen.getByTitle('feat/maelstrom-desk-mockup')).toHaveTextContent(
      'feat/maelstrom-desk-mockup',
    );
  });

  it('links a PR with a URL to the PR, in a new tab, and draws one without as text', () => {
    render(
      <>
        <PrRef
          pr={{
            number: 118,
            url: 'https://github.com/acme/northwind/pull/118',
            state: '',
            draft: false,
          }}
        />
        <PrRef pr={{ number: 119, url: '', state: '', draft: false }} />
      </>,
    );
    const link = screen.getByRole('link', { name: 'PR #118' });
    expect(link).toHaveAttribute('href', 'https://github.com/acme/northwind/pull/118');
    expect(link).toHaveAttribute('target', '_blank');
    expect(screen.queryByRole('link', { name: 'PR #119' })).toBeNull();
    expect(screen.getByLabelText('PR #119')).toHaveTextContent('119');
  });

  it('colours a PR with a state by its tone and says the state in its name', () => {
    render(
      <>
        <PrRef
          pr={{
            number: 120,
            url: 'https://github.com/acme/northwind/pull/120',
            state: 'ready',
            draft: false,
          }}
        />
        <PrRef pr={{ number: 121, url: '', state: '', draft: false }} />
      </>,
    );
    expect(screen.getByRole('link', { name: 'PR #120, ready to merge' })).toHaveAttribute(
      'data-tone',
      'good',
    );
    expect(screen.getByLabelText('PR #121')).not.toHaveAttribute('data-tone');
  });

  it('keeps the kind of an icon-only clean-up flag as its name and title', () => {
    render(<CleanUpFlag kind="CI failed" iconOnly />);
    const flag = screen.getByRole('img', { name: 'CI failed' });
    expect(flag).toHaveAttribute('title', 'CI failed');
    expect(flag).not.toHaveTextContent('CI failed');
  });
});
