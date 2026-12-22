import type { Story } from '@ladle/react';
import { useState } from 'react';
import { createMemoryRouter } from 'react-router';
import { FakeApp } from '../fake/FakeApp';
import type { Seed } from '../fake/seedWorld';
import { routes } from '../nav/routes';

export default { title: 'Docs / Docs tab' };

/**
 * The maelstrom project's docs, drawn by the real app on the seeded world. The tab opens at the
 * address the story names.
 *
 * What these stories answer that the suite cannot: whether the tree reads beside the doc in a
 * wide panel, whether it takes the width in a narrow one, and whether a long section of
 * folders scrolls on its own. Check 390px and a wide panel, in both schemes.
 */

const GUIDE = (title: string) =>
  [
    `# ${title}`,
    '',
    'Each worktree gets its own ports, so several run at once.',
    '',
    '## Setup',
    '',
    'Run `mael env start web`. See [the configuration reference](../reference/configuration.md#services)',
    'and [the README](../../README.md). The [GitHub repo](https://github.com/example/maelstrom) has the issues.',
    '',
    ...Array.from(
      { length: 12 },
      (_, i) => `${i + 1}. A step long enough to wrap in a narrow panel.`,
    ),
  ].join('\n');

const FILES: Record<string, string> = {
  'README.md': '# Maelstrom\n\nRead [the concepts](docs/guide/concepts.md) first.',
  'docs/guide/concepts.md': GUIDE('Concepts'),
  'docs/guide/multi-agent-workflow.md': GUIDE('The multi-agent workflow'),
  'docs/reference/configuration.md': GUIDE('Configuration'),
  'docs/dev/ci.md': GUIDE('CI'),
  'docs/dev/testing.md': GUIDE('Testing'),
  'cli/README.md': GUIDE('The CLI'),
  'orchestrator-ui/README.md': GUIDE('The orchestrator UI'),
};

const amend = (seed: Seed) => {
  seed.world.projectDocs = {
    maelstrom: {
      sections: [
        {
          label: 'Docs',
          layout: 'tree',
          docs: Object.keys(FILES)
            .filter((p) => p === 'README.md' || p.startsWith('docs/'))
            .sort()
            .map((path) => ({ path, title: path.split('/').at(-1)! })),
        },
        {
          label: 'Code',
          layout: 'flat',
          docs: [
            { path: 'cli/README.md', title: 'cli' },
            { path: 'orchestrator-ui/README.md', title: 'orchestrator-ui' },
          ],
        },
      ],
      files: FILES,
    },
  };
};

function Harness({ panel }: { panel: string }) {
  const [router] = useState(() =>
    createMemoryRouter(routes, { initialEntries: [`/desk/graph?panel=${panel}`] }),
  );
  return (
    <div style={{ height: '100vh' }}>
      <FakeApp amend={amend} router={router} />
    </div>
  );
}

export const FirstDoc: Story = () => <Harness panel="docs/maelstrom" />;

export const DeepDoc: Story = () => <Harness panel="docs/maelstrom/docs/guide/concepts.md" />;

export const NoDocs: Story = () => <Harness panel="docs/northwind" />;
