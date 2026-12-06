import GithubSlugger from 'github-slugger';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';

const parser = unified().use(remarkParse).use(remarkGfm);

/** One heading of a document's outline. */
export interface OutlineHeading {
  /** The heading's slug: its fragment, and its id after `HEADING_ID_PREFIX`. */
  slug: string;
  text: string;
  /** 0 for a level-2 heading, 1 for a level-3 heading. */
  depth: number;
}

type Node = { type: string; value?: string; depth?: number; children?: Node[] };

/** A node's text, as `rehype-slug` reads it to make the slug. */
const textOf = (node: Node): string => node.value ?? (node.children ?? []).map(textOf).join('');

/**
 * The level-2 and level-3 headings of a markdown body, each with the slug that `Markdown`'s
 * `headingIds` gives it. The slugs count every heading, as `rehype-slug` does, so a repeated
 * heading takes the same `-1` suffix.
 */
export function documentOutline(markdown: string): OutlineHeading[] {
  const slugger = new GithubSlugger();
  const tree = parser.parse(markdown) as Node;
  const out: OutlineHeading[] = [];
  const walk = (node: Node) => {
    if (node.type === 'heading') {
      const text = textOf(node);
      const slug = slugger.slug(text);
      if (node.depth === 2 || node.depth === 3) out.push({ slug, text, depth: node.depth - 2 });
      return;
    }
    node.children?.forEach(walk);
  };
  walk(tree);
  return out;
}
