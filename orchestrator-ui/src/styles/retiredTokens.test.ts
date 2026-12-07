import { readFileSync } from 'node:fs';
import { relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { lineOffences, SRC, sourceFiles } from '../test/sourceGate';

/**
 * The retired-token gate. A component names a brand token, never one of the
 * old semantic names that pointed at it. `docs/design/brand-guide.md` lists
 * the brand tokens.
 */

const RETIRED = [
  'bg',
  'bg-sunken',
  'bg-field',
  'bg-raised',
  'bg-control',
  'bg-control-hover',
  'border',
  'border-strong',
  'fg',
  'fg-literal',
  'fg-muted',
  'fg-faint',
  'fg-recessed',
  'fg-on-hue',
  'mark-neutral',
  'diff-modified',
  'diff-renamed',
  'tone-archival',
  'tone-dormant',
  'accent',
  'unanswered',
  'attention',
  'danger',
  'ok',
  'shadow-card',
  'shadow-drawer',
  'font',
  'font-display',
  'mono',
  'radius-sm',
  'radius',
  'radius-field',
  'radius-lg',
  'clamp-fade',
  'touch',
  'text-sm',
  'text-md',
  'text-lg',
  'text-xl',
  'text-body',
  'weight-semibold',
  'leading-tight',
  'leading-prose',
];

/** A retired name, or an old spacing step, not followed by a character that continues a name. */
const NAME = `--(?:${RETIRED.join('|')}|space-\\d+)(?![\\w-])`;
/** In CSS, any declaration or use. */
const IN_CSS = new RegExp(NAME);
/** In TypeScript, a use in a style value: prose and fixtures may name a token. */
const IN_TS = new RegExp(`var\\(${NAME}`);

describe('the retired-token gate', () => {
  it('finds a retired name, an old spacing step and a touch size, and passes a brand token', () => {
    const css = [
      'color: var(--fg-muted);',
      'gap: var(--space-2);',
      'min-height: var(--touch);',
      'border: 1px solid var(--border);',
      'color: var(--slate);',
      'border-radius: var(--radius-code);',
      'font-family: var(--font-mono);',
      '/* was --fg-muted */',
    ].join('\n');
    expect(lineOffences(css, (line) => IN_CSS.test(line))).toEqual([
      '1: color: var(--fg-muted);',
      '2: gap: var(--space-2);',
      '3: min-height: var(--touch);',
      '4: border: 1px solid var(--border);',
    ]);
  });

  it('finds a retired name in a TypeScript style value, and passes one named in prose', () => {
    expect(IN_TS.test("border: '1px solid var(--border)'")).toBe(true);
    expect(IN_TS.test('// The old --fg-muted is Slate now.')).toBe(false);
  });

  it.each(sourceFiles(SRC, ['.css']).map((path) => [relative(SRC, path), path] as const))(
    '%s names no retired token',
    (_file, path) => {
      expect(lineOffences(readFileSync(path, 'utf8'), (line) => IN_CSS.test(line))).toEqual([]);
    },
  );

  it('no style value in TypeScript names a retired token', () => {
    const files = [
      ...sourceFiles(SRC, ['.ts', '.tsx'], ['retiredTokens.test.ts']),
      ...sourceFiles(`${SRC}/../.ladle`, ['.ts', '.tsx']),
    ];
    const offences = files.flatMap((path) =>
      readFileSync(path, 'utf8')
        .split('\n')
        .flatMap((line, i) => (IN_TS.test(line) ? [`${relative(SRC, path)}:${i + 1}`] : [])),
    );
    expect(offences).toEqual([]);
  });
});
