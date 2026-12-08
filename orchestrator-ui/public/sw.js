// The service worker: it shows each **Push notification** and opens what a tap names.
// It has no fetch handler: a cache would hide a new build from `live/newBuild.ts`.
// See docs/dev/orchestrator-ui.md, "Push notifications".

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

// The payload is `{title, body, tag, uri, badge}`: `notification` in the server's `push.py`.
self.addEventListener('push', (event) => {
  const data = event.data ? event.data.json() : {};
  const shown = self.registration.showNotification(data.title || 'maelstrom', {
    body: data.body || '',
    tag: data.tag || 'maelstrom',
    renotify: true,
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    data: { uri: data.uri || '' },
  });
  const badge =
    typeof data.badge === 'number' && self.navigator.setAppBadge
      ? self.navigator.setAppBadge(data.badge)
      : Promise.resolve();
  event.waitUntil(Promise.all([shown, badge.catch(() => {})]));
});

// A tap with a window open brings it to the front and sends it `{type: 'open-link', uri}`:
// `push/openLinkMessages.ts` opens the URI in place, with no page load. With no window open,
// it opens `/link?uri=…`, which the app resolves as a link card does.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const uri = event.notification.data && event.notification.data.uri;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
      const open = windows.find((w) => w.focused) || windows[0];
      if (open) {
        if (uri) open.postMessage({ type: 'open-link', uri });
        return open.focus();
      }
      return self.clients.openWindow(uri ? `/link?uri=${encodeURIComponent(uri)}` : '/');
    }),
  );
});
