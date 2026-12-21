import { useCallback } from 'react';
import { useCommsById } from '../api/comms';
import { useOwnHost } from '../api/host';
import { useWorldAtCall } from '../api/worldStore';
import { useShowView } from '../layout/useBody';
import { useLayoutMode } from '../layout/useLayoutMode';
import { parseLinkUri } from '../protocol/linkUri';
import { zoneForState } from '../protocol/progress';
import { resolveLinkTarget } from '../selectors/linkTargets';
import { useAppStore } from '../store/store';
import { linkLocPatch } from './linkLoc';
import { useOpenCard } from './useOpenCard';
import { useGo, type GoOptions } from './useNav';

/**
 * A function that opens a link URI inside the app, in front: a card with the desk in view, a
 * session or document with the panel shown, a comm or a **Server prompt** in its dialog. A target that is missing,
 * or out of the app, opens the desk. The attention toast, `/link` and a **Push notification**
 * tap call it. It fetches nothing: call it under a reader that keeps the world loaded.
 */
export function useOpenLink(): (uri: string, opts?: GoOptions) => void {
  // Read when it runs, so the function keeps its identity across world changes.
  const worldNow = useWorldAtCall();
  const comms = useCommsById();
  const { idPrefix } = useOwnHost();
  const narrow = useLayoutMode() === 'narrow';
  const openTab = useAppStore((s) => s.openTab);
  const showView = useShowView();
  const openCard = useOpenCard();
  const go = useGo();
  return useCallback(
    (uri, opts) => {
      const link = parseLinkUri(uri);
      if (link.kind === 'prompt') {
        go({ prompt: link.promptId }, opts);
        return;
      }
      const target = resolveLinkTarget(worldNow(), comms, uri, idPrefix);
      const patch = target.kind === 'missing' ? null : linkLocPatch(target, narrow);
      if (target.kind === 'missing' || !patch) {
        showView();
        go({ view: 'desk', card: null, panel: null, commDetail: null }, opts);
      } else if (patch.card) {
        // A node's card opens on the list of its zone; a target with no state opens on the asks'.
        openCard(patch.card, zoneForState(target.state || 'needs-attention'), opts);
      } else if (patch.panel) {
        go({ panel: patch.panel, projectDetail: null }, opts);
        // The location may hold the tab already, so its sync does not show the panel.
        if (!narrow) openTab(patch.panel);
      } else {
        go(patch, opts);
      }
    },
    [worldNow, comms, idPrefix, narrow, openTab, showView, openCard, go],
  );
}
