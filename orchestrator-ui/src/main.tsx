import { StrictMode } from 'react';
import './styles/fonts';
import './styles/tokens.css';
import './styles/base.css';
import './styles/text.css';
import { createApiClient } from './api/http';
import { App } from './App';
import { trackVisualViewport } from './layout/visualViewport';
import { startReact, serverPerfFlag } from './perf/start';

trackVisualViewport(document.documentElement, window.visualViewport);

// The service worker shows each **Push notification**. It caches nothing. See `public/sw.js`.
if ('serviceWorker' in navigator) {
  navigator.serviceWorker
    .register('/sw.js', { scope: '/' })
    .catch((e: unknown) => console.warn('push: the service worker did not register', e));
}

// The REST API and the transcript sockets are same-origin: the dev server
// proxies `/api` to the orchestrator. The change stream is not — see
// `eventsUrl`. The server's perf flag picks the React DOM build first: see
// docs/dev/orchestrator-ui.md, "Perf log".
const createRoot = await startReact(await serverPerfFlag());
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App deps={{ api: createApiClient() }} />
  </StrictMode>,
);
