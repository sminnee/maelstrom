import { useQuery } from '@tanstack/react-query';
import { useApi } from './ApiProvider';
import { keys } from './keys';

/** The formats a card draws from a blob URL. See `useReadImage`. */
const RASTER = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

export interface ReadImageFile {
  /** The fetched bytes as a data URL. */
  src: string;
  /**
   * The file is not the bytes the agent read. `false` when the card has no
   * hash to compare with, or no `crypto.subtle` to compare by.
   */
  changed: boolean;
}

/**
 * The file an image `Read` named, compared with the hash of the bytes the
 * agent saw.
 *
 * The card draws `src`, a data URL of the fetched bytes, so the bytes hashed
 * are the bytes shown. A data URL drops the `sandbox` policy `/api/files`
 * serves with, so only a raster format is accepted: an SVG could run script.
 * Anything else fails the query. A data URL, not an object URL, because the
 * query cache then owns its lifetime and nothing has to revoke it.
 */
export function useReadImage(url: string | null, sha256: string | null) {
  const api = useApi();
  return useQuery({
    queryKey: keys.readImage(url ?? '', sha256),
    enabled: url !== null,
    staleTime: Infinity,
    retry: false,
    queryFn: async ({ signal }): Promise<ReadImageFile> => {
      const blob = await api.getBlob(url!, { signal });
      if (!RASTER.has(blob.type)) throw new Error(`not a raster image: ${blob.type}`);
      const bytes = await blob.arrayBuffer();
      const src = `data:${blob.type};base64,${base64Of(bytes)}`;
      if (!sha256 || !globalThis.crypto?.subtle) return { src, changed: false };
      const digest = await crypto.subtle.digest('SHA-256', bytes);
      return { src, changed: hex(digest) !== sha256 };
    },
  });
}

function hex(digest: ArrayBuffer): string {
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

function base64Of(bytes: ArrayBuffer): string {
  const view = new Uint8Array(bytes);
  let binary = '';
  // In chunks: one `fromCharCode` over a screenshot's bytes overflows the stack.
  for (let i = 0; i < view.length; i += 0x8000) {
    binary += String.fromCharCode(...view.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}
