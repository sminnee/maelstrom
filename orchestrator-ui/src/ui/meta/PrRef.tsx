import type { PrReading } from '../../selectors/cardPr';
import { prLabel, prTone } from '../../selectors/status';
import { Icon } from '../Icon';
import styles from './meta.module.css';

/**
 * A PR: the PR icon and its number, in the colour of its state. With a URL, it
 * links to the PR in a new tab. Its name holds the state in words: "PR #118, CI running".
 */
export function PrRef({ pr, className }: { pr: PrReading; className?: string }) {
  const label = prLabel(pr);
  const tone = pr.state || pr.draft ? prTone(pr.state, pr.draft) : undefined;
  const classes = [styles.pr, className].filter(Boolean).join(' ');
  const content = (
    <>
      <Icon name="pr" size={13} />
      {pr.number}
    </>
  );
  if (!pr.url)
    return (
      <span className={classes} aria-label={label} title={label} data-tone={tone}>
        {content}
      </span>
    );
  return (
    <a
      className={classes}
      href={pr.url}
      target="_blank"
      rel="noreferrer"
      aria-label={label}
      title={label}
      data-tone={tone}
      // A link in a node's facts row must not also toggle the node.
      onClick={(e) => e.stopPropagation()}
    >
      {content}
    </a>
  );
}
