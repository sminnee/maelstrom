import type { FoundLink } from '../selectors/linkTargets';
import { changesTab } from '../selectors/tabs';
import type { LocPatch } from './location';

/**
 * The location a **Link card**'s target opens. A URL out of the app has none. A worktree opens
 * its card when wide, and its changes when narrow, where no card draws it.
 */
export function linkLocPatch(target: FoundLink, narrow: boolean): LocPatch | null {
  const { action } = target;
  switch (action.kind) {
    case 'card':
      return { card: action.card };
    case 'comm':
      return { commDetail: action.commId };
    case 'tab':
      return { panel: action.tab };
    case 'worktree':
      return narrow
        ? { panel: changesTab(action.worktreeId) }
        : { card: { kind: 'worktree', id: action.worktreeId } };
    case 'external':
      return null;
  }
}
