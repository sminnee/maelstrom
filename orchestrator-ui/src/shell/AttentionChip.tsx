import { useLayoutMode } from '../layout/useLayoutMode';
import { zoneForState } from '../protocol/progress';
import { nextAttentionNode } from '../selectors/attention';
import { focusedTaskId } from '../selectors/tabs';
import { useWorld } from '../api/useWorld';
import { useAppStore } from '../store/store';
import { cardOf, useCard } from '../nav/useCard';
import { useLoc } from '../nav/useNav';
import { useOpenCard } from '../nav/useOpenCard';
import { usePromptDialog } from '../nav/useOverlays';
import { useWaits } from './useWaits';
import { Tag } from '../ui/Tag';
import styles from './AttentionChip.module.css';

/**
 * The attention tag of the top bar: "N needs you", for the attention items and the
 * unanswered agents on the desk, and the **Server prompts** with no owner agent. Hidden at 0. A
 * click opens the first such prompt in the prompt dialog, then the next node that needs the
 * user: the asks first, then the unanswered. The desk moves its view to the node it opens.
 * `bounce` is the id of the item an attention toast shows now: each new id bounces the tag.
 */
export function AttentionChip({ bounce }: { bounce?: string | undefined }) {
  const { world } = useWorld();
  const { panel } = useLoc();
  const tabs = useAppStore((s) => s.ui.tabs);
  const { expandedNodeId } = useCard();
  const narrow = useLayoutMode() === 'narrow';
  const openCard = useOpenCard();
  const { nodes, prompts, count } = useWaits();
  const promptDialog = usePromptDialog();
  if (count === 0) return null;

  const onClick = () => {
    if (prompts[0] && !promptDialog.promptId) {
      promptDialog.open(prompts[0].id);
      return;
    }
    const current = narrow
      ? expandedNodeId
      : (expandedNodeId ?? focusedTaskId(world, tabs, panel?.key ?? null));
    const next = nodes.find((n) => n.id === nextAttentionNode(nodes, current));
    // An unanswered node sits in the same zone as an ask.
    if (next) openCard(cardOf(next), zoneForState('needs-attention'));
  };

  const rest = `${count === 1 ? 'needs' : 'need'} you`;
  const words = `${count} ${rest}`;
  return (
    <button
      type="button"
      className={`bareButton ${styles.chip}`}
      data-testid="attention-chip"
      data-count={count}
      data-bounce={bounce}
      aria-label={words}
      onClick={onClick}
    >
      {/* A new key draws the tag again, so its bounce plays again. */}
      <Tag key={bounce} tone="attention">
        <span data-testid="attention-count">
          {count}
          <span className={styles.rest}> {rest}</span>
        </span>
      </Tag>
    </button>
  );
}
