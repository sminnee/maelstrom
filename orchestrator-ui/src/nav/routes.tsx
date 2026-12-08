import type { ReactNode } from 'react';
import { replace, type LoaderFunctionArgs, type RouteObject } from 'react-router';
import { AppShell } from '../shell/AppShell';
import { defaultDeskMode, FOREMAN_PATH, oldDeskRoutes, screenRoutes } from './location';
import { LinkRedirect } from './LinkRedirect';

/**
 * The path a **Push notification** opens when no window is open: `/link?uri=<link URI>`.
 * `sw.js` names it too.
 */
const LINK_PATH = '/link';

/**
 * One route per screen, under a layout route that draws `layout`. The screens share that
 * route, so a move between them keeps the layout mounted: `useLoc` reads which one matched.
 * Any other path, `/` among them, redirects to the desk in place of its entry, and keeps its
 * search: Back must not land on a path that redirects again. The desk mode is
 * `defaultDeskMode()`: the list on a phone, else the graph. `/desk` and its old card paths
 * redirect the same way, to the same card in the default **Desk mode**. `/foreman` redirects to
 * the desk with the **Foreman tab** open. `/link` opens what a link URI names.
 */
export function routesFor(layout: ReactNode): RouteObject[] {
  return [
    { element: layout, children: screenRoutes() },
    // Built from the params, not the request's path: that path holds the router's basename.
    ...oldDeskRoutes().map(({ path, to }) => ({
      path,
      loader: ({ request, params }: LoaderFunctionArgs) =>
        replace(`${to(params)}${new URL(request.url).search}`),
      HydrateFallback: () => null,
    })),
    {
      path: FOREMAN_PATH,
      loader: ({ request }: LoaderFunctionArgs) => {
        const search = new URLSearchParams(new URL(request.url).search);
        search.set('panel', 'foreman');
        return replace(`/desk/${defaultDeskMode()}?${search.toString()}`);
      },
      HydrateFallback: () => null,
    },
    { path: LINK_PATH, element: <LinkRedirect /> },
    {
      path: '*',
      loader: ({ request }) => replace(`/desk/${defaultDeskMode()}${new URL(request.url).search}`),
      // The loader runs before the first render: nothing is drawn while it redirects.
      HydrateFallback: () => null,
    },
  ];
}

/** The app's routes: the shell on every screen. */
export const routes = routesFor(<AppShell />);
