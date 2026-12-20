import { afterEach, describe, expect, it } from 'vitest';
import { waitFor } from '@testing-library/react';
import { startPerfReporter, type PerfReporter } from './perf/reporter';
import { clickNode, renderApp } from './test/renderApp';

let reporter: PerfReporter | undefined;
afterEach(() => reporter?.stop());

describe('the perf areas', () => {
  it('report the commits of a node click to the perf reporter', async () => {
    reporter = startPerfReporter({
      observeEvents: () => () => {},
      observeFrames: () => () => {},
      onPageHide: () => () => {},
      now: () => performance.now(),
      send: () => {},
      context: () => ({
        version: null,
        ua: '',
        screen: null,
        view: null,
        nodes: 0,
        panelTab: null,
      }),
      global: {},
    });
    await renderApp();
    const before = reporter.commits().length;

    clickNode('NORT-7');

    await waitFor(() => {
      const ids = new Set(
        reporter!
          .commits()
          .slice(before)
          .map((c) => c.id),
      );
      expect(ids).toContain('app');
      expect(ids).toContain('desk');
      expect(ids).toContain('card');
    });
  });
});
