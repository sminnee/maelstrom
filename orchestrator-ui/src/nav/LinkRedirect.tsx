import { Navigate, useSearchParams } from 'react-router';
import { useComms, useCommsById } from '../api/comms';
import { useOwnHost } from '../api/host';
import { useWorld } from '../api/useWorld';
import { useLayoutMode } from '../layout/useLayoutMode';
import { resolveLinkTarget } from '../selectors/linkTargets';
import { defaultLoc, toHref, withLoc } from './location';
import { linkLocPatch } from './linkLoc';

/**
 * `/link?uri=<link URI>`: the place the **Link card** of that URI opens, in place of this
 * entry. A tap on a **Push notification** opens it. A target that is missing opens the desk.
 */
export function LinkRedirect() {
  const [search] = useSearchParams();
  const { world, status } = useWorld();
  const commsLoading = useComms().isPending;
  const comms = useCommsById();
  const { idPrefix } = useOwnHost();
  const narrow = useLayoutMode() === 'narrow';
  // Until the world arrives, nothing is known to be missing.
  if (status === 'loading' || commsLoading) return null;
  const target = resolveLinkTarget(world, comms, search.get('uri') ?? '', idPrefix);
  const patch = target.kind === 'missing' ? null : linkLocPatch(target, narrow);
  return <Navigate to={toHref(withLoc(defaultLoc(), patch ?? {}))} replace />;
}
