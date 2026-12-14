import type { Story } from '@ladle/react';
import { makeLoginAttention } from '../../fake/fixtures';
import { LoginPrompt } from './LoginPrompt';

export default { title: 'Session / Login prompt' };

const login = makeLoginAttention().login!;

/** Beside the composer, at a session panel's width: the code reads across a desk. */
export const Wide: Story = () => (
  <div style={{ maxWidth: 560, padding: 'var(--u-3)' }}>
    <LoginPrompt login={login} />
  </div>
);

/**
 * On a phone, at 390px. The code and Copy wrap before they overflow, and a long fact
 * value is cut short.
 */
export const Narrow: Story = () => (
  <div style={{ maxWidth: 390, padding: 'var(--u)' }}>
    <LoginPrompt
      login={{
        ...login,
        facts: [
          ...login.facts,
          { label: 'askastro-admin', value: '606311892834 / AdministratorAccess' },
        ],
      }}
    />
  </div>
);
