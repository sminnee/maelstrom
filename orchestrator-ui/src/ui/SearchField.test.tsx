import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SearchField } from './SearchField';

function Harness({ seen }: { seen: string[] }) {
  const [text, setText] = useState('');
  return (
    <SearchField
      label="Search files"
      value={text}
      onChange={(t) => {
        seen.push(t);
        setText(t);
      }}
    />
  );
}

describe('SearchField', () => {
  it('reports each change of its text', async () => {
    const seen: string[] = [];
    render(<Harness seen={seen} />);
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search files' }), 'ab');
    expect(seen).toEqual(['a', 'ab']);
    expect(screen.getByRole('searchbox', { name: 'Search files' })).toHaveValue('ab');
  });
});
