import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter } from 'react-router';
import '../styles/fonts';
import '../styles/tokens.css';
import '../styles/base.css';
import '../styles/text.css';
import { trackVisualViewport } from '../layout/visualViewport';
import { startPerfReporting } from '../perf/start';
import { routes } from '../nav/routes';
import { FakeApp } from './FakeApp';
import { ScenarioIndex } from './ScenarioIndex';
import { isScenarioName, SCENARIOS, type Scenario } from './scenarios';

/** The fake mode's entry. `/scenario/<name>` is the app's base, so every URL of the app works under it. */
trackVisualViewport(document.documentElement, window.visualViewport);

const params = new URLSearchParams(window.location.search);
const scenario = window.location.pathname.match(/^\/scenario\/([^/]+)/)?.[1] ?? null;

// The fake records slow inputs, for a local baseline; `?perf=off` stops that. It posts
// nothing: records stay in `window.__maelPerf`.
if (params.get('perf') !== 'off') {
  startPerfReporting({
    basename: scenario ? `/scenario/${scenario}` : '',
    post: () => undefined,
  });
}
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {isScenarioName(scenario) ? (
      <FakeApp
        scenario={scenario}
        ui={(SCENARIOS[scenario] as Scenario).ui}
        router={createBrowserRouter(routes, { basename: `/scenario/${scenario}` })}
        keepTabs
        hold={params.has('hold')}
        refuse={params.get('refuse') ?? undefined}
        churn={Number(params.get('churn')) || undefined}
      />
    ) : (
      <ScenarioIndex />
    )}
  </StrictMode>,
);
