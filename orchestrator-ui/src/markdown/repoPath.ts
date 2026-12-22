/** A ref with a scheme, a protocol-relative or rooted path, or a fragment. */
export const NOT_RELATIVE = /^([a-z][a-z0-9+.-]*:|\/|#)/i;

/** A repo-relative path, and the fragment the ref named, `''` for none. */
export interface RepoPath {
  path: string;
  fragment: string;
}

/**
 * A relative ref in the file at `from`, resolved against that file's folder. `null` for a ref
 * that is not relative, and for one that climbs out of the repo.
 */
export function resolveRepoPath(from: string, ref: string): RepoPath | null {
  if (NOT_RELATIVE.test(ref)) return null;
  const hash = ref.indexOf('#');
  const fragment = hash < 0 ? '' : ref.slice(hash + 1);
  const parts = from.split('/').slice(0, -1);
  for (const part of ref.split(/[?#]/, 1)[0]!.split('/')) {
    if (part === '..') {
      if (parts.length === 0) return null;
      parts.pop();
    } else if (part && part !== '.') parts.push(decoded(part));
  }
  return { path: parts.join('/'), fragment };
}

/** A path segment with its percent escapes undone; a malformed escape stays. */
function decoded(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}
