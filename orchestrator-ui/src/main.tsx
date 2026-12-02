import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
// Heading face, self-hosted rather than fetched: the app must draw with no public internet.
import '@fontsource/inter-tight/latin-600.css';
import './styles/tokens.css';
import './styles/base.css';
import './styles/text.css';
import { createApiClient } from './api/http';
import { App } from './App';
import { trackVisualViewport } from './layout/visualViewport';

trackVisualViewport(document.documentElement, window.visualViewport);

// The REST API and the transcript sockets are same-origin: the dev server
// proxies `/api` to the orchestrator. The change stream is not — see
// `eventsUrl`.
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App deps={{ api: createApiClient() }} />
  </StrictMode>,
);
