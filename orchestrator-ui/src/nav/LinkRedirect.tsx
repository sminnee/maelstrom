import { useEffect, useRef } from 'react';
import { useSearchParams } from 'react-router';
import { useComms } from '../api/comms';
import { useWorldStatus } from '../api/useWorld';
import { useOpenLink } from './useOpenLink';

/**
 * `/link?uri=<link URI>`: opens what the URI names in place of this entry, as `useOpenLink`
 * does. A tap on a **Push notification** with no window open starts the app here.
 */
export function LinkRedirect() {
  const [search] = useSearchParams();
  const { status } = useWorldStatus();
  const commsLoading = useComms().isPending;
  const openLink = useOpenLink();
  const opened = useRef(false);
  // Until the world arrives, nothing is known to be missing.
  const ready = status !== 'loading' && !commsLoading;
  useEffect(() => {
    if (!ready || opened.current) return;
    opened.current = true;
    openLink(search.get('uri') ?? '', { replace: true });
  }, [ready, openLink, search]);
  return null;
}
