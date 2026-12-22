import { beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { QueryClient } from '@tanstack/react-query';
import { makeAgent } from './fake/fixtures';
import type { FakeServer } from './fake/fakeServer';
import { renderApp } from './test/renderApp';

/**
 * The maelstrom project's docs: a README that links a guide, an image, a file and a site. A tab
 * the URL opened read the docs at load, so it reads them again.
 */
function seedDocs(server: FakeServer, queryClient?: QueryClient) {
  server.world.projectDocs = {
    maelstrom: {
      sections: [
        {
          label: 'Docs',
          layout: 'tree',
          docs: [
            { path: 'README.md', title: 'README.md' },
            { path: 'docs/dev/testing.md', title: 'testing.md' },
          ],
        },
        {
          label: 'Code',
          layout: 'flat',
          docs: [{ path: 'cli/README.md', title: 'cli' }],
        },
      ],
      files: {
        'README.md': [
          '# Maelstrom',
          '',
          'Read [the testing guide](docs/dev/testing.md#suites).',
          '',
          'See [the config](.maelstrom.yaml) and [the site](https://example.com).',
          '',
          '![The flow](docs/flow.png)',
        ].join('\n'),
        'docs/dev/testing.md': '# Testing\n\n## Suites\n\nBack to [the README](../../README.md).',
        'cli/README.md': '# CLI',
      },
    },
  };
  if (queryClient) act(() => void queryClient.invalidateQueries({ queryKey: ['projectDocs'] }));
}

const openMenu = async (user: ReturnType<typeof userEvent.setup>, project: string) => {
  const lane = await waitFor(() => {
    const found = document.querySelector<HTMLElement>(
      `[data-testid="lane"][data-lane="${project}"]`,
    );
    expect(found).not.toBeNull();
    return found!;
  });
  await user.click(within(lane).getByRole('button', { name: `${project} menu` }));
  return within(screen.getByRole('menu', { name: `${project} menu` }));
};

const panelValue = (router: { state: { location: { search: string } } }) =>
  new URLSearchParams(router.state.location.search).get('panel');

describe('the project docs', () => {
  // jsdom has no `scrollIntoView`, and `vi.spyOn` needs a method to wrap.
  let scrolled: MockInstance<Element['scrollIntoView']>;
  beforeEach(() => {
    Object.defineProperty(Element.prototype, 'scrollIntoView', {
      configurable: true,
      writable: true,
      value: () => {},
    });
    scrolled = vi.spyOn(Element.prototype, 'scrollIntoView');
  });

  it('lists Docs, the GitHub repo, each project link and Project details in the Project menu', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp();
    const project = server.world.projects.maelstrom!;

    const menu = await openMenu(user, 'maelstrom');

    expect(menu.getAllByRole('menuitem').map((i) => i.textContent)).toEqual([
      'Docs',
      'GitHub',
      ...project.links.map((l) => l.label),
      'Project details',
    ]);
    expect(menu.getByRole('menuitem', { name: 'GitHub' })).toHaveAttribute('href', project.repoUrl);
    expect(menu.getByRole('menuitem', { name: project.links[0]!.label })).toHaveAttribute(
      'href',
      project.links[0]!.url,
    );
  });

  it('has no Project menu on the lane of a free agent with no project', async () => {
    const { server } = await renderApp();
    act(() =>
      server.change({ kind: 'agent', ids: ['loose'] }, (w) => {
        w.agents.loose = makeAgent({ id: 'loose', taskId: '', project: '', worktreeId: '' });
      }),
    );
    const lane = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('[data-testid="lane"][data-lane=""]');
      expect(found).not.toBeNull();
      return found!;
    });
    expect(within(lane).queryByRole('button', { name: / menu$/ })).toBeNull();
  });

  it('opens the Docs tab from the menu on the first doc, with the tree of each section', async () => {
    const user = userEvent.setup();
    const { server, router } = await renderApp();
    seedDocs(server);

    await user.click((await openMenu(user, 'maelstrom')).getByRole('menuitem', { name: 'Docs' }));

    const panel = within(screen.getByTestId('panel-body'));
    expect(await panel.findByRole('heading', { name: 'Maelstrom' })).toBeInTheDocument();
    expect(panelValue(router)).toBe('docs/maelstrom');
    const tree = within(panel.getByRole('navigation', { name: 'Docs' }));
    expect(tree.getAllByRole('heading').map((h) => h.textContent)).toEqual(['Docs', 'Code']);
    expect(tree.getByRole('link', { name: 'README.md' })).toHaveAttribute('aria-current', 'page');
    // A flat section shows its titles; a tree section, its folders.
    expect(tree.getByRole('link', { name: 'cli' })).toBeInTheDocument();
    expect(tree.getByText('docs/dev')).toBeInTheDocument();
  });

  it('picks a doc from the tree, and the URL holds it', async () => {
    const user = userEvent.setup();
    const { server, router } = await renderApp();
    seedDocs(server);
    await user.click((await openMenu(user, 'maelstrom')).getByRole('menuitem', { name: 'Docs' }));
    const panel = within(screen.getByTestId('panel-body'));

    await user.click(await panel.findByRole('link', { name: 'cli' }));

    expect(await panel.findByRole('heading', { name: 'CLI' })).toBeInTheDocument();
    expect(panelValue(router)).toBe('docs/maelstrom/cli/README.md');
  });

  it('opens a relative doc link in the tab with its fragment, and Back returns', async () => {
    const user = userEvent.setup();
    const { server, router, queryClient } = await renderApp({
      url: '/desk?panel=docs/maelstrom/README.md',
    });
    seedDocs(server, queryClient);
    const panel = within(screen.getByTestId('panel-body'));

    await user.click(await panel.findByRole('link', { name: 'the testing guide' }));

    expect(await panel.findByRole('heading', { name: 'Testing' })).toBeInTheDocument();
    expect(panelValue(router)).toBe('docs/maelstrom/docs/dev/testing.md#suites');
    await waitFor(() =>
      expect(scrolled.mock.contexts).toContain(panel.getByRole('heading', { name: 'Suites' })),
    );
    // The way back resolves against the doc's own folder.
    expect(panel.getByRole('link', { name: 'the README' })).toHaveAttribute(
      'href',
      expect.stringContaining('panel=docs/maelstrom/README.md'),
    );

    act(() => void router.navigate(-1));
    expect(await panel.findByRole('heading', { name: 'Maelstrom' })).toBeInTheDocument();
  });

  it('opens a site and a non-doc file in a new browser tab, and draws a relative image', async () => {
    const { server, queryClient } = await renderApp({
      url: '/desk?panel=docs/maelstrom/README.md',
    });
    seedDocs(server, queryClient);
    const panel = within(screen.getByTestId('panel-body'));

    const site = await panel.findByRole('link', { name: 'the site' });
    expect(site).toHaveAttribute('href', 'https://example.com');
    expect(site).toHaveAttribute('target', '_blank');
    const file = panel.getByRole('link', { name: 'the config' });
    expect(file).toHaveAttribute('href', '/api/projects/maelstrom/docs/raw?path=.maelstrom.yaml');
    expect(file).toHaveAttribute('target', '_blank');
    expect(panel.getByRole('img', { name: 'The flow' })).toHaveAttribute(
      'src',
      '/api/projects/maelstrom/docs/raw?path=docs%2Fflow.png',
    );
  });

  it('says a project with no docs has none, and where to name them', async () => {
    await renderApp({ url: '/desk?panel=docs/northwind' });
    const panel = within(screen.getByTestId('panel-body'));

    expect(await panel.findByText(/No docs\./)).toHaveTextContent('docs:');
  });
});
