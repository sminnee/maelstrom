import { useMemo } from 'react';
import { DiffBlock, HighlightedRows } from '../../ui/DiffRow';
import { editToDiffRows } from '../diffRows';
import styles from './cards.module.css';

export function EditCard({
  path,
  oldString,
  newString,
  pathLine = false,
}: {
  path: string;
  oldString: string;
  newString: string;
  /** Draw the path above the diff, for a view with no summary row that names it. */
  pathLine?: boolean;
}) {
  const rows = useMemo(() => editToDiffRows(oldString, newString), [oldString, newString]);
  return (
    <DiffBlock className={styles.diff} path={pathLine ? path : undefined}>
      <HighlightedRows rows={rows} path={path} />
    </DiffBlock>
  );
}
