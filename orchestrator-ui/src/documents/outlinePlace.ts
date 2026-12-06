/** The width of the document outline, in px. */
export const OUTLINE_WIDTH = 220;
/** The space between the outline's right edge and the content, in px: `var(--u-3)`. */
export const OUTLINE_GAP = 24;

/**
 * The outline's left edge, in px from the panel's left edge. With no room left of
 * `contentLeft`, it is 0 and the outline overlaps the content.
 */
export function outlineLeft({
  contentLeft,
  width,
  gap,
}: {
  contentLeft: number;
  width: number;
  gap: number;
}): number {
  return Math.max(0, contentLeft - gap - width);
}
