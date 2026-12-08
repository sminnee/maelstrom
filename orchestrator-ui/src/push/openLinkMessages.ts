import { useEffect, useRef } from 'react';
import { useWorldStatus } from '../api/useWorld';
import { useOpenLink } from '../nav/useOpenLink';

/** The message `sw.js` sends an open window when a **Push notification** is tapped. */
interface OpenLinkMessage {
  type: 'open-link';
  uri: string;
}

const isOpenLink = (data: unknown): data is OpenLinkMessage => {
  const msg = data as Partial<OpenLinkMessage> | null;
  return msg?.type === 'open-link' && typeof msg.uri === 'string';
};

/** Call `openLink` with the URI of each `open-link` message `target` hears. Returns the stop. */
export function listenForOpenLink(
  target: EventTarget,
  openLink: (uri: string) => void,
): () => void {
  const onMessage = (event: Event) => {
    const { data } = event as MessageEvent<unknown>;
    if (isOpenLink(data)) openLink(data.uri);
  };
  target.addEventListener('message', onMessage);
  return () => target.removeEventListener('message', onMessage);
}

/**
 * Open what a tapped **Push notification** names in this window, in place: the service
 * worker sends a message rather than load `/link`, so the app keeps its state. A tap that
 * comes before the world loads waits for it, as `/link` does: until then, nothing is known
 * to be missing.
 */
export function useOpenLinkMessages(): void {
  const openLink = useOpenLink();
  const ready = useWorldStatus().status !== 'loading';
  // The listener stays for the page's life; these refs give it the latest of each.
  const now = useRef({ openLink, ready });
  const pending = useRef<string | null>(null);
  useEffect(() => {
    now.current = { openLink, ready };
    if (!ready || pending.current === null) return;
    const uri = pending.current;
    pending.current = null;
    openLink(uri);
  }, [openLink, ready]);
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    const stop = listenForOpenLink(navigator.serviceWorker, (uri) => {
      if (now.current.ready) now.current.openLink(uri);
      else pending.current = uri;
    });
    // An added listener does not start the queue as `onmessage` does.
    navigator.serviceWorker.startMessages();
    return stop;
  }, []);
}
