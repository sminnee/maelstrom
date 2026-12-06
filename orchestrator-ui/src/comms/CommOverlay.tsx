import { useCommDetail } from '../nav/useOverlays';
import type { OpenItemPlace } from '../shell/OpenItem';
import { CommEditor } from './CommEditor';

/**
 * The comm the location's `cdetail` opens, over a view other than Comms: a comm chip opens it.
 * The Comms pane draws its own, beside the list.
 */
export function CommOverlay({ place }: { place: OpenItemPlace }) {
  const detail = useCommDetail();
  if (!detail.commId) return null;
  return (
    <CommEditor key={detail.commId} commId={detail.commId} place={place} onClose={detail.close} />
  );
}
