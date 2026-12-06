import type { PrReading } from '../selectors/cardPr';
import { PrRef } from '../ui/meta/PrRef';

/**
 * A worktree's pull request as a `PrRef`, or nothing when the reading has no number. `link`
 * false drops the link and keeps the reading.
 */
export function PrChip({
  pr,
  link = true,
  className,
}: {
  pr?: PrReading;
  /**
   * Set false where the reference sits inside a button or a link. An anchor may not nest in
   * one: the HTML is invalid and focus behaviour is undefined. The reading survives — only the
   * link goes, and the row's own click still opens it.
   */
  link?: boolean;
  className?: string;
}) {
  if (!pr?.number) return null;
  return <PrRef pr={link ? pr : { ...pr, url: '' }} className={className} />;
}
