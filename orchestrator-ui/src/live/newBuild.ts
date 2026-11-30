import { useEffect, useRef, useState } from 'react';
import type { ConnectionState } from './changeStream';

/** How often a visible page checks for a New build. */
export const CHECK_INTERVAL_MS = 10 * 60_000;

/** Vite writes each built entry script here, under a content-hashed name. */
const ASSETS_PREFIX = '/assets/';

/** The `src` of the page's entry script, as the page wrote it; `null` when it has none. */
export function entryScript(doc: Document): string | null {
  return doc.querySelector('script[type="module"][src]')?.getAttribute('src') ?? null;
}

/**
 * Whether the server has a New build: an `index.html` whose entry script is
 * not the one this page runs. `connection` is the change stream's state: a
 * reconnect triggers a check. See docs/dev/orchestrator-ui.md, "The new-build
 * check".
 */
export function useNewBuild(connection: ConnectionState): boolean {
  const [isNew, setIsNew] = useState(false);
  const check = useRef<(() => void) | null>(null);

  useEffect(() => {
    const current = entryScript(document);
    if (!current?.startsWith(ASSETS_PREFIX)) return;
    let etag: string | null = null;
    let busy = false;
    let found = false;
    const run = async () => {
      if (busy || found) return;
      busy = true;
      try {
        const response = await fetch('/', {
          cache: 'no-store',
          headers: etag ? { 'If-None-Match': etag } : {},
        });
        if (response.status !== 200) return;
        etag = response.headers.get('ETag') ?? etag;
        const fetched = entryScript(
          new DOMParser().parseFromString(await response.text(), 'text/html'),
        );
        if (fetched?.startsWith(ASSETS_PREFIX) && fetched !== current) {
          found = true;
          setIsNew(true);
        }
      } catch {
        // The server is away: the next trigger checks again.
      } finally {
        busy = false;
      }
    };
    const runIfVisible = () => {
      if (document.visibilityState === 'visible') void run();
    };
    check.current = () => void run();
    document.addEventListener('visibilitychange', runIfVisible);
    const timer = setInterval(runIfVisible, CHECK_INTERVAL_MS);
    return () => {
      check.current = null;
      document.removeEventListener('visibilitychange', runIfVisible);
      clearInterval(timer);
    };
  }, []);

  // A server upgrade restarts the server, so the change stream drops and comes
  // back: the earliest point when a New build can be on the server.
  const before = useRef(connection);
  useEffect(() => {
    const dropped = before.current === 'reconnecting';
    before.current = connection;
    if (connection === 'live' && dropped) check.current?.();
  }, [connection]);

  return isNew;
}
