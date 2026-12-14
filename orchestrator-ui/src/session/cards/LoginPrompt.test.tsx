import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { makeAttention, makeLoginAttention } from '../../fake/fixtures';
import { LoginPrompt, LoginPrompts } from './LoginPrompt';

const item = makeLoginAttention();

describe('LoginPrompt', () => {
  it('shows the title, who to log in as, the code, the link and the facts', () => {
    render(<LoginPrompt login={item.login!} />);
    const prompt = screen.getByRole('group', { name: 'AWS SSO: example' });
    expect(prompt).toHaveTextContent('Log in as the agent user, in a private browser window');
    expect(screen.getByTestId('login-code')).toHaveTextContent('ABCD-EFGH');
    expect(screen.getByRole('link', { name: /Open the sign-in page/ })).toHaveAttribute(
      'href',
      'https://example.awsapps.com/start/#/device?user_code=ABCD-EFGH',
    );
    const fact = within(prompt).getByText('dev').closest('div')!;
    expect(within(fact).getByRole('definition')).toHaveTextContent('111111111111 / dev-read');
    expect(prompt).toHaveTextContent('The code expires at');
  });

  it('copies the code, and offers no answer', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    render(<LoginPrompt login={item.login!} />);
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Copy']);
    await user.click(screen.getByRole('button', { name: 'Copy' }));
    expect(writeText).toHaveBeenCalledWith('ABCD-EFGH');
  });
});

describe('LoginPrompts', () => {
  it('draws each open login item, and no cleared one or other kind', () => {
    render(
      <LoginPrompts
        items={[
          item,
          makeLoginAttention({ id: 'login-2', clearedAt: '2026-09-01T00:05:00Z' }),
          makeAttention({ kind: 'question' }),
        ]}
      />,
    );
    expect(screen.getAllByTestId('login-prompt')).toHaveLength(1);
  });
});
