import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { HEADING_ID_PREFIX } from '../markdown/Markdown';
import { documentOutline } from '../markdown/outline';
import styles from './DocumentTab.module.css';
import { TABLE_REGION } from '../ui/TableScroll';
import { OUTLINE_GAP, OUTLINE_WIDTH, outlineLeft } from './outlinePlace';

/**
 * The outline of a document: its level-2 and level-3 headings. The heading in view is
 * marked, and a click on one goes to it.
 */
export function Outline({
  body,
  column,
  source,
  title,
  onPick,
}: {
  /** The document's scroll box: the outline watches its headings scroll in it. */
  body: RefObject<HTMLElement | null>;
  /** The text column in the scroll box: with the tables, the content the outline sits left of. */
  column: RefObject<HTMLElement | null>;
  /** The markdown the body renders. */
  source: string;
  title: string;
  onPick: (slug: string) => void;
}) {
  const headings = useMemo(() => documentOutline(source), [source]);
  const [current, setCurrent] = useState<string | null>(null);

  // The heading in view is the first one in the top part of the box. A long part has no
  // heading in view, so the mark stays on the last one that was. A passive effect: the
  // scroll box is a later sibling, so its ref is not yet set when layout effects run here.
  useEffect(() => {
    const root = body.current;
    if (!root || typeof IntersectionObserver !== 'function') return;
    const ids = new Set(headings.map((h) => HEADING_ID_PREFIX + h.slug));
    const nodes = [...root.querySelectorAll<HTMLElement>('[id]')].filter((n) => ids.has(n.id));
    const seen = new Set<string>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) seen.add(e.target.id);
          else seen.delete(e.target.id);
        }
        const first = nodes.find((n) => seen.has(n.id));
        if (first) setCurrent(first.id.slice(HEADING_ID_PREFIX.length));
      },
      { root, rootMargin: '0px 0px -60% 0px' },
    );
    nodes.forEach((n) => observer.observe(n));
    return () => observer.disconnect();
  }, [body, headings]);

  // Measure the whole document, not the part in view, so the outline does not move on scroll.
  // Hidden until the first measure, so it does not paint at the panel edge and then jump.
  const nav = useRef<HTMLElement>(null);
  const [left, setLeft] = useState<number | null>(null);
  useEffect(() => {
    const root = body.current;
    const self = nav.current;
    const text = column.current;
    if (!root || !self || !text) return;
    const measure = () => {
      const panel = self.offsetParent ?? root;
      const edges = [text, ...root.querySelectorAll(TABLE_REGION)].map(
        (n) => n.getBoundingClientRect().left,
      );
      const contentLeft = Math.min(...edges) - panel.getBoundingClientRect().left;
      setLeft(outlineLeft({ contentLeft, width: OUTLINE_WIDTH, gap: OUTLINE_GAP }));
    };
    measure();
    if (typeof ResizeObserver !== 'function') return;
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    observer.observe(text);
    return () => observer.disconnect();
  }, [body, column, source]);

  return (
    <nav
      ref={nav}
      className={styles.outline}
      style={{
        left: left ?? 0,
        width: OUTLINE_WIDTH,
        visibility: left === null ? 'hidden' : undefined,
      }}
      aria-label="Outline"
    >
      <span className="eyebrow">{title}</span>
      {headings.map((h) => (
        <button
          key={h.slug}
          type="button"
          className={styles.outlineItem}
          data-depth={h.depth}
          aria-current={h.slug === current ? 'location' : undefined}
          onClick={() => {
            setCurrent(h.slug);
            onPick(h.slug);
          }}
        >
          {h.text}
        </button>
      ))}
    </nav>
  );
}
