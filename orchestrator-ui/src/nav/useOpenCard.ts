import { useCallback } from 'react';
import { useShowView } from '../layout/useBody';
import { useLayoutMode } from '../layout/useLayoutMode';
import type { Zone } from '../protocol/progress';
import type { Card } from './location';
import { useGo, type GoOptions } from './useNav';

/**
 * A function that opens a node's card in front. Wide and medium bring the desk in front of
 * the panel. Narrow opens the card's screen over the list of `zone`.
 */
export function useOpenCard(): (card: Card, zone: Zone, opts?: GoOptions) => void {
  const narrow = useLayoutMode() === 'narrow';
  const showView = useShowView();
  const go = useGo();
  return useCallback(
    (card, zone, opts) => {
      if (narrow) {
        // Close from the detail lands on a list that holds the node, so the zone moves on the
        // entry under it. Narrow ignores `opts`: this move always replaces.
        go({ zone }, { replace: true });
        // The detail is the top screen: a screen left over it would hide the card.
        go({ card, panel: null });
        return;
      }
      showView();
      go({ card }, opts);
    },
    [narrow, showView, go],
  );
}
