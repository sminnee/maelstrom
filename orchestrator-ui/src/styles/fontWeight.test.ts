import { readFileSync } from 'node:fs';
import { relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { lineOffences, SRC, sourceFiles } from '../test/sourceGate';

/**
 * The font-weight gate. A weight is one the brand guide uses: 400, 500, 700 or 800. No rule
 * needs 600, so no face shows it.
 */
const ALLOWED =
  /^(?:400|500|700|800|normal|bold|inherit|var\(--weight-medium\))(?:\s*!important)?$/;

/** `font-weight` in CSS, `fontWeight` in an inline style. */
const FONT_WEIGHT = /(?:^\s*font-weight\s*:|\bfontWeight\s*:)\s*([^;,}\n]*)/;

const unquoted = (value: string) => value.trim().replace(/^(['"])(.*)\1$/, '$2');

function offends(line: string): boolean {
  const weight = FONT_WEIGHT.exec(line)?.[1];
  return weight !== undefined && !ALLOWED.test(unquoted(weight));
}

describe('the font-weight gate', () => {
  it('finds a 600 and an unknown token, and passes the brand weights', () => {
    const css = [
      '.a { }',
      '  font-weight: 600;',
      '  font-weight: var(--weight-heavy);',
      '  /* font-weight: 600; */',
      '  font-weight: 700;',
      '  font-weight: var(--weight-medium);',
      '  font-weight: inherit;',
      '  font-weight: normal;',
      '  font-weight: 800 !important;',
    ].join('\n');
    expect(lineOffences(css, offends)).toEqual([
      '2: font-weight: 600;',
      '3: font-weight: var(--weight-heavy);',
    ]);
  });

  it('reads an inline style the same way', () => {
    const tsx = [
      "<p style={{ fontWeight: 600, color: 'red' }} />",
      "<p style={{ fontWeight: '600' }} />",
      '<p style={{ fontWeight: 700 }} />',
    ].join('\n');
    expect(lineOffences(tsx, offends)).toEqual([
      "1: <p style={{ fontWeight: 600, color: 'red' }} />",
      "2: <p style={{ fontWeight: '600' }} />",
    ]);
  });

  const files = sourceFiles(SRC, ['.css', '.tsx']);
  it.each(files.map((path) => [relative(SRC, path), path] as const))(
    '%s uses a brand weight',
    (_file, path) => {
      expect(lineOffences(readFileSync(path, 'utf8'), offends)).toEqual([]);
    },
  );
});
