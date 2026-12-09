/** A box in px, in the coordinates of the box that holds the card. */
export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** The space between the card and the clicked card, and between the card and the bounds. */
const GAP = 8;

/**
 * Where an open card goes beside the card it opens from: to its right when it fits in
 * `bounds`, else to its left, top level with it. The top moves up so the card ends inside
 * `bounds`, and a side that does not fit either way keeps the card inside `bounds` too.
 */
export function placeBeside(
  anchor: Box,
  card: { width: number; height: number },
  bounds: Box,
): { left: number; top: number } {
  const right = anchor.right + GAP;
  const fitsRight = right + card.width <= bounds.right - GAP;
  const fitsLeft = anchor.left - GAP - card.width >= bounds.left + GAP;
  const left = fitsRight
    ? right
    : fitsLeft
      ? anchor.left - GAP - card.width
      : Math.max(bounds.left + GAP, bounds.right - GAP - card.width);
  const top = Math.max(bounds.top + GAP, Math.min(anchor.top, bounds.bottom - GAP - card.height));
  return { left, top };
}
