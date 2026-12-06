import { useState } from 'react';
import { useOwnHost } from '../api/host';
import { useCard } from '../nav/useCard';
import { nodeTitle } from '../selectors/graph';
import { CanvasCard } from './CanvasCard';
import { CollapseButton } from './CollapseButton';
import { ExpandedCard } from './ExpandedCard';
import { nodeSize } from './nodeLook';
import type { Stop } from './lanes';
import styles from './NodeCard.module.css';

/** The width of the expanded node's card, as in the mockup. Its height comes from its content. */
export const CARD_WIDTH = 340;
/** How far right of its node an expanded card reaches: its width and a margin. */
export const EXPANDED_REACH = CARD_WIDTH + 40;
/** The height the card is placed for until it is measured. */
const FIRST_HEIGHT = 240;

/** A box in plane px. */
export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const hits = (a: Rect, b: Rect) =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/** The box of a node's shape, its ring included. */
export function shapeRect(stop: Pick<Stop, 'x' | 'y' | 'look'>): Rect {
  const r = nodeSize(stop.look) / 2 + (stop.look.waits ? 6 : 0);
  return { left: stop.x - r, top: stop.y - r, right: stop.x + r, bottom: stop.y + r };
}

/**
 * Where the card of a node goes: the first of four spots, right-top,
 * left-top, right-bottom and left-bottom of the node, that keeps clear of the
 * plane's top and left edges and covers no card in `keep`. With no such spot, the first.
 */
export function placeCard(
  node: Rect,
  size: { width: number; height: number },
  keep: readonly Rect[],
): { x: number; y: number } {
  const spots: [number, number][] = [
    [node.right + 16, node.top - 12],
    [node.left - size.width - 16, node.top - 12],
    [node.right + 16, node.bottom - size.height + 12],
    [node.left - size.width - 16, node.bottom - size.height + 12],
  ];
  const fits = ([left, top]: [number, number]) => {
    const box = { left, top, right: left + size.width, bottom: top + size.height };
    return left >= 8 && top >= 8 && !keep.some((k) => hits(box, k));
  };
  const [x, y] = spots.find(fits) ?? spots[0]!;
  return { x, y };
}

/**
 * The expanded node's card. It grows from the node beside it, where it covers
 * no card of a node that waits on the user.
 */
export function NodeCard({
  stop,
  keep,
  open,
  onClosed,
}: {
  stop: Stop;
  /** The cards of the nodes that wait on the user, which the card must not cover. */
  keep: readonly Rect[];
  open: boolean;
  onClosed: () => void;
}) {
  const { collapse } = useCard();
  const { idPrefix } = useOwnHost();
  const [height, setHeight] = useState(FIRST_HEIGHT);
  const { node, look } = stop;
  const position = placeCard(shapeRect(stop), { width: CARD_WIDTH, height }, keep);
  const size = nodeSize(look);
  return (
    <CanvasCard
      label={nodeTitle(node, idPrefix)}
      className={styles.card}
      position={position}
      from={{ width: size, height: size }}
      open={open}
      onClosed={onClosed}
      onHeight={setHeight}
      waits={look.waits}
    >
      <ExpandedCard
        node={node}
        open={open}
        onDone={() => collapse()}
        closeControl={<CollapseButton />}
      />
    </CanvasCard>
  );
}
