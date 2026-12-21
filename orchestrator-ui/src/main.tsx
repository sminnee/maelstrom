import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/fonts';
import './styles/tokens.css';
import './styles/base.css';
import './styles/text.css';
import { createApiClient } from './api/http';
import { App } from './App';
import { trackVisualViewport } from './layout/visualViewport';

trackVisualViewport(document.documentElement, window.visualViewport);

// The service worker shows each **Push notification**. It caches nothing. See `public/sw.js`.
if ('serviceWorker' in navigator) {
  navigator.serviceWorker
    .register('/sw.js', { scope: '/' })
    .catch((e: unknown) => console.warn('push: the service worker did not register', e));
}

// The REST API and the transcript sockets are same-origin: the dev server
// proxies `/api` to the orchestrator. The change stream is not — see
// `eventsUrl`.
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App deps={{ api: createApiClient() }} />
  </StrictMode>,
);
