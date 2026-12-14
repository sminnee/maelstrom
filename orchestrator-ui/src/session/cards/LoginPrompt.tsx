import type { Attention, LoginDetail } from '../../protocol/attention';
import { loginItems } from '../../selectors/logins';
import { ExternalLink } from '../../shell/ExternalLink';
import { CopyButton } from '../../ui/CopyButton';
import styles from './LoginPrompt.module.css';

/** The time of day `iso` names, as hours and minutes. */
function timeOfDay(iso: string): string {
  const time = new Date(iso);
  return Number.isNaN(time.getTime())
    ? iso
    : time.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/**
 * A **Login prompt**: the code to enter, the page to enter it on, and what the login
 * covers. It offers no answer: the item clears when the login ends or the code expires.
 */
export function LoginPrompt({ login }: { login: LoginDetail }) {
  return (
    <div role="group" className={styles.prompt} aria-label={login.title} data-testid="login-prompt">
      <div className={`eyebrow ${styles.head}`}>Login · {login.title}</div>
      {login.loginAs && (
        <p className={styles.loginAs}>
          Log in as <strong>{login.loginAs}</strong>
        </p>
      )}
      <div className={styles.codeRow}>
        <code className={styles.code} data-testid="login-code">
          {login.code}
        </code>
        <CopyButton text={login.code} />
      </div>
      <ExternalLink href={login.url} className={styles.link}>
        Open the sign-in page
      </ExternalLink>
      {login.facts.length > 0 && (
        <dl className={styles.facts}>
          {login.facts.map((f) => (
            <div key={f.label} className={styles.fact}>
              <dt>{f.label}</dt>
              <dd className="truncate" title={f.value}>
                {f.value}
              </dd>
            </div>
          ))}
        </dl>
      )}
      <p className={styles.expires}>The code expires at {timeOfDay(login.expiresAt)}.</p>
    </div>
  );
}

/** Each open Login prompt of `items`, or nothing. */
export function LoginPrompts({ items }: { items: readonly Attention[] }) {
  const logins = loginItems(items);
  if (logins.length === 0) return null;
  return (
    <>
      {logins.map((item) => (
        <LoginPrompt key={item.id} login={item.login} />
      ))}
    </>
  );
}
