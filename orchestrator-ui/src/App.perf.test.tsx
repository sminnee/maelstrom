import { afterEach, describe, expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { keys } from './api/keys';
import { perfReporter } from './perf/reporter';
import { renderApp } from './test/renderApp';

afterEach(() => perfReporter()?.stop());

describe('the UI start and the Perf log', () => {
  it('draws the app with no reporter while the host reply is held', async () => {
    await renderApp({ ready: false });

    expect(await screen.findByTestId('top-bar')).toBeVisible();
    expect(perfReporter()).toBeNull();
  });

  it('draws the app with no reporter when the host reply is refused', async () => {
    const { queryClient } = await renderApp({
      refuse: [{ route: /\/api\/host$/, error: { status: 500, code: 'internal' } }],
    });

    await waitFor(() => expect(queryClient.getQueryState(keys.host())?.status).toBe('error'));
    expect(screen.getByTestId('top-bar')).toBeVisible();
    expect(perfReporter()).toBeNull();
  });

  it.each([true, false])('with perfLog %s in the host reply, reports to match', async (on) => {
    const { server, queryClient } = await renderApp({ ready: false });
    server.world.perfLog = on;
    server.release();

    await waitFor(() => expect(queryClient.getQueryState(keys.host())?.status).toBe('success'));
    await waitFor(() => expect(perfReporter() !== null).toBe(on));
  });

  it('keeps the one reporter when the app unmounts and mounts again', async () => {
    const mount = async () => {
      const app = await renderApp({ ready: false });
      app.server.world.perfLog = true;
      app.server.release();
      await waitFor(() =>
        expect(app.queryClient.getQueryState(keys.host())?.status).toBe('success'),
      );
      return app;
    };
    const { unmount } = await mount();
    await waitFor(() => expect(perfReporter()).not.toBeNull());
    const first = perfReporter();

    unmount();
    expect(perfReporter()).toBe(first);
    await mount();
    expect(perfReporter()).toBe(first);
  });
});
