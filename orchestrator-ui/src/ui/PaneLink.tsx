import type { MouseEventHandler, ReactNode } from 'react';
import styles from './PaneLink.module.css';

/** A row of pane links, named for a screen reader. */
export function PaneLinks({ label, children }: { label: string; children: ReactNode }) {
  return (
    <nav className={styles.links} aria-label={label}>
      {children}
    </nav>
  );
}

/**
 * A pane link: plain text in Slate. The one in front is Ink at 700, with a 3 px Ink rule below
 * it. A link, so it opens in a new window too; the caller gives the click that moves in place.
 */
export function PaneLink({
  href,
  on,
  onClick,
  children,
}: {
  href: string;
  /** Whether its view is in front. */
  on: boolean;
  onClick?: MouseEventHandler<HTMLAnchorElement>;
  children: ReactNode;
}) {
  return (
    <a
      href={href}
      className={`${styles.link} nowrap`}
      aria-current={on ? 'true' : undefined}
      onClick={onClick}
    >
      {children}
    </a>
  );
}
