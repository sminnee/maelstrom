import { Icon } from '../Icon';
import styles from './meta.module.css';

/** A PR: the PR icon and its number. With a URL, it links to the PR in a new tab. */
export function PrRef({ number, url }: { number: number; url?: string }) {
  const content = (
    <>
      <Icon name="pr" size={13} />
      {number}
    </>
  );
  if (!url)
    return (
      <span className={styles.pr} aria-label={`PR #${number}`}>
        {content}
      </span>
    );
  return (
    <a
      className={styles.pr}
      href={url}
      target="_blank"
      rel="noreferrer"
      aria-label={`PR #${number}`}
      // A link in a node's facts row must not also toggle the node.
      onClick={(e) => e.stopPropagation()}
    >
      {content}
    </a>
  );
}
