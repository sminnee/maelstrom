import type { Comm } from '../protocol/entities';
import { useCommDetail } from '../nav/useOverlays';
import { commLabel } from '../selectors/comms';
import { CommRef } from '../ui/meta/CommRef';
import styles from './CommChip.module.css';

/**
 * A comm as its `CommRef`, the comm icon and its **Comm codename** in `--comm`, or its id before
 * it has one. The title names the comm in full. A click opens the comm editor, over any view.
 * With `interactive={false}` it is a plain span: a chip inside a link must not be a button.
 */
export function CommChip({
  comm,
  className,
  interactive = true,
}: {
  comm: Pick<Comm, 'id' | 'codename' | 'title'>;
  className?: string;
  interactive?: boolean;
}) {
  const detail = useCommDetail();
  const label = commLabel(comm);
  const shared = {
    'data-comm-id': comm.id,
    title: comm.title ? `${label}: ${comm.title}` : label,
    children: <CommRef codename={label} />,
  };
  if (!interactive)
    return (
      <span
        className={[styles.chip, styles.static, className].filter(Boolean).join(' ')}
        {...shared}
      />
    );
  return (
    <button
      type="button"
      className={[styles.chip, className].filter(Boolean).join(' ')}
      {...shared}
      onClick={(e) => {
        // The node behind it is itself a click target: opening the comm must not expand it.
        e.stopPropagation();
        detail.open(comm.id);
      }}
    />
  );
}
