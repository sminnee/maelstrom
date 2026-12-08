import type { ReactNode } from 'react';
import { statusWords } from '../../selectors/status';
import { Tag } from '../Tag';
import styles from './meta.module.css';

/**
 * The status and the state, as one fact: the status tag, then the agent's
 * state words. An attention item's tag reads "Needs you" in a Seal outline,
 * and its words are in Seal text. `words` can be a link, such as one to the
 * agent's session; `after` follows the words, such as the drift caret.
 */
export function StatusState({
  status,
  words,
  needsYou = false,
  after,
}: {
  status: string;
  words?: ReactNode;
  needsYou?: boolean;
  after?: ReactNode;
}) {
  return (
    <span className={styles.statusState} data-needs-you={needsYou || undefined}>
      {needsYou ? <Tag tone="attention">Needs you</Tag> : <Tag>{statusWords(status)}</Tag>}
      {words !== undefined && words !== '' && <span className={styles.stateWords}>{words}</span>}
      {after}
    </span>
  );
}
