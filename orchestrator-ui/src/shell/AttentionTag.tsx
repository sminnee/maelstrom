import { useOpenLink } from '../nav/useOpenLink';
import { AttentionChip } from './AttentionChip';
import { AttentionToast } from './AttentionToast';
import { useAttentionToasts } from './useAttentionToasts';
import styles from './AttentionTag.module.css';

/** The attention tag of the top bar, and the **Attention toast** under it. */
export function AttentionTag() {
  const { toast, dismiss } = useAttentionToasts();
  const openLink = useOpenLink();
  return (
    <span className={styles.tag}>
      <AttentionChip bounce={toast?.id} />
      <AttentionToast
        toast={toast}
        onOpen={(shown) => {
          openLink(shown.uri);
          dismiss();
        }}
      />
    </span>
  );
}
