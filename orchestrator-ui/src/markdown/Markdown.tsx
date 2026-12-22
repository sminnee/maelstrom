import { memo, useMemo, type MouseEvent } from 'react';
import ReactMarkdown, { defaultUrlTransform, type Components } from 'react-markdown';
import type { PluggableList } from 'unified';
import rehypeSlug from 'rehype-slug';
import remarkGfm from 'remark-gfm';
import { isLinkUri } from '../protocol/linkUri';
import { LinkCard } from './LinkCard';
import { ImageLightbox } from '../ui/ImageLightbox';
import { TableScroll } from '../ui/TableScroll';
import styles from './Markdown.module.css';

type Attention = 'high' | 'low';
type Segment = { attention: Attention; source: string };

/** A tag at line start. Text after it on the same line opens the new segment. */
const ATTENTION_TAG = /^ {0,3}<user-attention(?:\s+([^>]*))?>[ \t]*(.*)$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;

function closesFence(line: string, fence: { char: string; length: number }): boolean {
  return new RegExp(`^ {0,3}${fence.char}{${fence.length},}[\\t ]*$`).test(line);
}

/** Split on line-start attention tags without interpreting tags inside code fences. */
export function attentionSegments(source: string): Segment[] {
  const segments: Segment[] = [];
  let attention: Attention = 'high';
  let lines: string[] = [];
  let fence: { char: string; length: number } | null = null;
  const push = () => {
    if (lines.length) segments.push({ attention, source: lines.join('\n') });
    lines = [];
  };

  const read = (line: string): void => {
    const fenceText = line.match(FENCE)?.[1];
    if (fence) {
      lines.push(line);
      if (closesFence(line, fence)) {
        fence = null;
      }
      return;
    }
    if (fenceText) {
      fence = { char: fenceText.charAt(0), length: fenceText.length };
      lines.push(line);
      return;
    }
    const tag = line.match(ATTENTION_TAG);
    if (tag) {
      push();
      attention = tag[1] === 'low' ? 'low' : 'high';
      // The text after the tag is a line of its own: it can open a fence or hold a tag.
      const rest = tag[2] ?? '';
      if (rest.trim()) read(rest);
      return;
    }
    lines.push(line);
  };

  for (const line of source.split('\n')) read(line);
  push();
  return segments;
}

/** The containers a browser plays. */
const VIDEO_PATH = /\.(webm|mp4|mov)$/i;

/** Whether `src` names a video, read off its path so a query string does not hide it. */
function isVideo(src: string): boolean {
  return VIDEO_PATH.test(src.split(/[?#]/, 1)[0] ?? '');
}

/**
 * Keeps a `mael:` link, which react-markdown's default drops as an unknown
 * scheme. Every other URL takes the default's rule.
 */
function urlTransform(url: string): string {
  return isLinkUri(url) ? url : defaultUrlTransform(url);
}

/** Where a link goes: the `href` to render, and what a click does instead of following it. */
export interface LinkTarget {
  href: string;
  /** Called on a plain click, which then does not follow the link. */
  onOpen?: () => void;
  /** Open in a new browser tab. */
  external?: boolean;
}

/** Maps a link's `href` in the source to where it goes. */
export type ResolveLink = (href: string) => LinkTarget;

/** A click with no modifier: one a page may take over. A modified click opens a browser tab. */
const plainClick = (event: MouseEvent) =>
  event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;

/**
 * A `mael:` link is a **Link card**. Every other link stays an ordinary one, or goes where
 * `resolveLink` sends it.
 */
function linkComponent(resolveLink: ResolveLink | undefined): Components['a'] {
  return function Link({ node, ...anchor }) {
    // The hast node is not an attribute. Every other prop is: a footnote's link carries
    // its id and its label.
    void node;
    if (isLinkUri(anchor.href)) return <LinkCard uri={anchor.href} label={anchor.children} />;
    if (!resolveLink || anchor.href === undefined) return <a {...anchor} />;
    const { href, onOpen, external } = resolveLink(anchor.href);
    return (
      <a
        {...anchor}
        href={href}
        {...(external && { target: '_blank', rel: 'noreferrer' })}
        onClick={
          onOpen &&
          ((event) => {
            if (!plainClick(event)) return;
            event.preventDefault();
            onOpen();
          })
        }
      />
    );
  };
}

/** The link component with no resolver, made once. */
const plainLink = linkComponent(undefined);

/** A hast node, read only as far as the `svg` fence needs. */
type HastNode = {
  type: string;
  tagName?: string;
  value?: string;
  properties?: { className?: unknown };
  children?: HastNode[];
};

function hastText(node: HastNode): string {
  return node.value ?? (node.children ?? []).map(hastText).join('');
}

/** The text of a `pre` whose one child is `code.language-svg`, else null. */
function svgFenceText(pre: HastNode | undefined): string | null {
  const children = pre?.children ?? [];
  const code = children.length === 1 ? children[0] : undefined;
  if (code?.tagName !== 'code') return null;
  const classes = code.properties?.className;
  if (!Array.isArray(classes) || !classes.includes('language-svg')) return null;
  return hastText(code);
}

const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * The SVG's `<title>`, or `Diagram`, as alt text. Null when the text is not
 * SVG an `<img>` can draw: a fence that is still streaming, or a root with no
 * SVG namespace.
 */
function svgAlt(text: string): string | null {
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  const root = doc.documentElement;
  if (root.localName !== 'svg' || root.namespaceURI !== SVG_NS) return null;
  if (doc.getElementsByTagName('parsererror').length) return null;
  const title = Array.from(root.children).find((el) => el.nodeName === 'title');
  return title?.textContent?.trim() || 'Diagram';
}

/**
 * A fenced `svg` block draws as its picture, in an `<img>` so it runs no
 * script. See "Showing an image" in docs/dev/orchestrator-ui.md.
 */
const pre: Components['pre'] = ({ node, children }) => {
  const text = svgFenceText(node as HastNode | undefined);
  const alt = text === null ? null : svgAlt(text);
  if (text === null || alt === null) return <pre>{children}</pre>;
  return (
    <div className={styles.diagram}>
      <ImageLightbox
        src={`data:image/svg+xml,${encodeURIComponent(text)}`}
        alt={alt}
        variant="diagram"
      />
    </div>
  );
};

/** Maps an image ref in the source to the URL to load it from. */
export type ResolveSrc = (src: string) => string;

/**
 * Memoised on its props. A partial message re-renders the transcript a few
 * times a second, and a card whose text did not change skips the parse.
 */
const MarkdownContent = memo(function MarkdownContent({
  source,
  resolveSrc,
  resolveLink,
  headingIds,
}: {
  source: string;
  resolveSrc?: ResolveSrc;
  resolveLink?: ResolveLink;
  headingIds?: boolean;
}) {
  const a = useMemo(() => (resolveLink ? linkComponent(resolveLink) : plainLink), [resolveLink]);
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      rehypePlugins={headingIds ? REHYPE_SLUG : undefined}
      urlTransform={urlTransform}
      components={{
        a,
        img: ({ src: ref, alt }) => {
          if (typeof ref !== 'string') return null;
          const src = resolveSrc ? resolveSrc(ref) : ref;
          if (isVideo(src)) {
            // `metadata`, so a document with several recordings loads none whole.
            return (
              <video
                className={styles.video}
                src={src}
                controls
                preload="metadata"
                aria-label={alt || 'Video'}
              />
            );
          }
          return <ImageLightbox src={src} alt={alt ?? ''} />;
        },
        pre,
        th: ({ children, style }) => (
          <th className="eyebrow" style={style}>
            {children}
          </th>
        ),
        // `node` has no parent, so Markdown.module.css keeps a nested table in
        // its column.
        table: ({ children }) => (
          <TableScroll className={styles.tableScroll}>
            <table>{children}</table>
          </TableScroll>
        ),
      }}
    >
      {source}
    </ReactMarkdown>
  );
});

/** Before each heading id, so a heading such as `Root` cannot take an id the app uses. */
export const HEADING_ID_PREFIX = 'doc-';

/** Stable, so the memo does not re-parse. */
const REHYPE_SLUG: PluggableList = [[rehypeSlug, { prefix: HEADING_ID_PREFIX }]];

/** Render agent markdown, including its user-attention ranks. */
export function Markdown({
  source,
  className,
  resolveSrc,
  resolveLink,
  headingIds,
  ...rest
}: {
  source: string;
  className?: string;
  /** Maps each image ref; pass a stable function, or the memo re-parses. */
  resolveSrc?: ResolveSrc;
  /**
   * Maps each link, other than a `mael:` Link card; pass a stable function, or the memo
   * re-parses. Without it, a link is an ordinary one.
   */
  resolveLink?: ResolveLink;
  /**
   * Give each heading its GitHub slug as an id, after `HEADING_ID_PREFIX`,
   * as the server's fragments name it. Off by default: a page of many messages would repeat ids. Each
   * attention segment is its own tree, so a duplicate heading in a later
   * segment restarts its `-1` count; documents rarely carry attention tags.
   */
  headingIds?: boolean;
} & Omit<React.HTMLAttributes<HTMLDivElement>, 'className' | 'children'>) {
  return (
    <div className={[styles.markdown, className].filter(Boolean).join(' ')} {...rest}>
      {attentionSegments(source).map((segment, index) =>
        segment.attention === 'low' ? (
          // Working detail: in full, in small Slate text.
          <div key={index} className={styles.quiet} data-testid="quiet">
            <MarkdownContent
              source={segment.source}
              resolveSrc={resolveSrc}
              resolveLink={resolveLink}
              headingIds={headingIds}
            />
          </div>
        ) : (
          <MarkdownContent
            key={index}
            source={segment.source}
            resolveSrc={resolveSrc}
            resolveLink={resolveLink}
            headingIds={headingIds}
          />
        ),
      )}
    </div>
  );
}
