import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { documentOutline } from './outline';

const SLUG_CASES: { name: string; markdown: string; slugs: string[] }[] = JSON.parse(
  readFileSync(resolve(__dirname, '../../../lib/domain/fixtures/heading-slugs.json'), 'utf8'),
).cases;

describe('documentOutline', () => {
  // A click on an outline heading goes to the fragment of that name, so each slug must be
  // one the server gives the heading.
  it.each(SLUG_CASES.map((c) => [c.name, c] as const))(
    'gives each heading its server fragment: %s',
    (_, { markdown, slugs }) => {
      const outline = documentOutline(markdown).map((h) => h.slug);
      // An empty outline would match any fixture: one with a level-2 or level-3 heading lists it.
      expect(outline.length > 0).toBe(/^#{2,3} /m.test(markdown));
      expect(slugs.filter((s) => outline.includes(s))).toEqual(outline);
    },
  );

  it('lists the level-2 and level-3 headings, with their depth and text', () => {
    expect(documentOutline('# Title\n\n## Set `up`\n\n### Keys\n\n#### Deep\n\n## Run')).toEqual([
      { slug: 'set-up', text: 'Set up', depth: 0 },
      { slug: 'keys', text: 'Keys', depth: 1 },
      { slug: 'run', text: 'Run', depth: 0 },
    ]);
  });
});
