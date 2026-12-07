import { useLayoutMode } from '../layout/useLayoutMode';
import { useShowView } from '../layout/useBody';
import { zoneForState } from '../protocol/progress';
import { nextAttentionNode } from '../selectors/attention';
import { focusedTaskId } from '../selectors/tabs';
import { useWorld } from '../api/useWorld';
import { useAppStore } from '../store/store';
import { cardOf, useCard } from '../nav/useCard';
import { useGo, useLoc } from '../nav/useNav';
import { useWaits } from './useWaits';
import { Tag } from '../ui/Tag';
import styles from './AttentionChip.module.css';

/**
 * The attention tag of the top bar: "N needs you", for the attention items and the
 * unanswered agents on the desk. Hidden at 0. A click opens the next node that needs the
 * user: the asks first, then the unanswered. The desk moves its view to the node it opens.
 */
export function AttentionChip() {
  const { world } = useWorld();
  const { panel } = useLoc();
  const tabs = useAppStore((s) => s.ui.tabs);
  const { expandedNodeId, open } = useCard();
  const narrow = useLayoutMode() === 'narrow';
  const showView = useShowView();
  const go = useGo();
  const { nodes, count } = useWaits();
  if (count === 0) return null;

  const onClick = () => {
    const current = narrow
      ? expandedNodeId
      : (expandedNodeId ?? focusedTaskId(world, tabs, panel?.key ?? null));
    const next = nodes.find((n) => n.id === nextAttentionNode(nodes, current));
    if (!next) return;
    if (narrow) {
      // Close from the detail lands on a list that holds the node, so the zone moves on the
      // entry under it. An unanswered node sits in the same zone as an ask.
      go({ zone: zoneForState('needs-attention') }, { replace: true });
      // The detail is the top screen: a screen left over it would hide where the tag went.
      go({ card: cardOf(next), panel: null });
      return;
    }
    // A card is on the desk, so the desk comes in front of the panel.
    showView();
    open(cardOf(next), false);
  };

  const words = `${count} ${count === 1 ? 'needs' : 'need'} you`;
  return (
    <button
      type="button"
      className={`bareButton ${styles.chip}`}
      data-testid="attention-chip"
      data-count={count}
      onClick={onClick}
    >
      <Tag tone="attention">
        <span data-testid="attention-count">{words}</span>
      </Tag>
    </button>
  );
}
