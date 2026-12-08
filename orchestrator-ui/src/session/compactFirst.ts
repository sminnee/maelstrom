import { useState } from 'react';
import type { Agent } from '../protocol/entities';
import { useNow } from '../ui/useNow';

/**
 * **Compact first**: the composer's choice to compact the session before the
 * message goes. See `CONTEXT.md`, "Compact first".
 */

/** Under this context, a cache rebuild costs less than a compaction. */
export const COMPACT_FIRST_MIN_TOKENS = 100_000;

/**
 * The prompt cache lives 60 minutes from the agent's last model request. The
 * 2-minute margin covers clock skew and the time the send takes to arrive.
 */
export const CACHE_COLD_AFTER_MS = 58 * 60_000;

/** Whether the composer offers the choice: an idle or stopped agent with a large context. */
export function offersCompactFirst(agent: Agent | undefined): boolean {
  return (
    !!agent &&
    (agent.state === 'idle' || agent.state === 'exited') &&
    agent.contextTokens >= COMPACT_FIRST_MIN_TOKENS
  );
}

/** Whether the agent's prompt cache has gone cold at `now`. An unknown time is not cold. */
export function cacheIsCold(lastRequestAt: string, now: number): boolean {
  const at = Date.parse(lastRequestAt);
  return !Number.isNaN(at) && now - at >= CACHE_COLD_AFTER_MS;
}

export interface CompactFirst {
  offered: boolean;
  /** Whether a send compacts first: the user's choice, else whether the cache is cold. */
  on: boolean;
  set: (on: boolean) => void;
  /** The message went: the next one starts from the cache again. */
  reset: () => void;
}

/**
 * The composer's Compact first choice. It turns on by itself when the cache
 * goes cold while the user types; a choice the user made holds until the send.
 */
export function useCompactFirst(agent: Agent | undefined): CompactFirst {
  const now = useNow();
  const [choice, setChoice] = useState<boolean | null>(null);
  const offered = offersCompactFirst(agent);
  return {
    offered,
    on: offered && (choice ?? cacheIsCold(agent?.lastRequestAt ?? '', now)),
    set: setChoice,
    reset: () => setChoice(null),
  };
}
