import type { ReactNode } from 'react';
import styles from './meta.module.css';

/**
 * A row of facts, in the look of the brand guide's Metadata table. Each fact keeps its width, and a
 * `.truncate` child gives way first. `wrap` lets the facts take a second line in place of a cut.
 */
export function FactsRow({
  children,
  wrap = false,
  className,
  testId,
  as: Tag = 'div',
}: {
  children: ReactNode;
  wrap?: boolean;
  className?: string;
  testId?: string;
  /** `span` inside a link or a button, where a `div` may not go. */
  as?: 'div' | 'span';
}) {
  return (
    <Tag
      className={[styles.facts, className].filter(Boolean).join(' ')}
      data-wrap={wrap || undefined}
      data-testid={testId}
    >
      {children}
    </Tag>
  );
}
