import { resolveRepoPath } from '../markdown/repoPath';

/**
 * Where a link in a doc goes: another doc (or a heading of this one) in the Docs tab, a repo
 * file's bytes, or a page outside the app.
 */
export type DocLink =
  | { kind: 'doc'; path: string; fragment: string }
  | { kind: 'file'; path: string }
  | { kind: 'external'; href: string };

/** A link `href` in the doc at `from`. A relative `.md` path is a doc; any other is a file. */
export function docLink(from: string, href: string): DocLink {
  if (href.startsWith('#')) return { kind: 'doc', path: from, fragment: href.slice(1) };
  const target = resolveRepoPath(from, href);
  if (!target) return { kind: 'external', href };
  if (/\.md$/i.test(target.path)) return { kind: 'doc', ...target };
  return { kind: 'file', path: target.path };
}
