import type { PrReading } from '../../selectors/cardPr';
import { prLabel, prTone } from '../../selectors/status';
import { Icon } from '../Icon';
import styles from './meta.module.css';

/**
 * A PR: the PR icon and its number, in the colour of its state. With a URL, it
 * links to the PR in a new tab.
 */
export function PrRef({ pr }: { pr: PrReading }) {
  const label = prLabel(pr);
  const tone = pr.state || pr.draft ? prTone(pr.state, pr.draft) : undefined;
  const content = (
    <>
      <Icon name="pr" size={13} />
      {pr.number}
    </>
  );
  if (!pr.url)
    return (
      <span className={styles.pr} aria-label={label} data-tone={tone}>
        {content}
      </span>
    );
  return (
    <a
      className={styles.pr}
      href={pr.url}
      target="_blank"
      rel="noreferrer"
      aria-label={label}
      data-tone={tone}
      // A link in a node's facts row must not also toggle the node.
      onClick={(e) => e.stopPropagation()}
    >
      {content}
    </a>
  );
}
