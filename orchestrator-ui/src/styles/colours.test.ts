import { readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { lineOffences, SRC, sourceFiles } from '../test/sourceGate';

/**
 * The colour gate. Each colour a screen draws is a brand token or an alias of
 * one, so no stylesheet or component names a colour literal. The two token
 * files are the exception. A test or a story may: its literals draw a fixture
 * picture, not the app.
 *
 * The font-host gate. The faces are served from the app's own origin, so no
 * page names a font host.
 */

/** A colour function, in either kind of file. */
const FUNCTION = /\b(?:rgba?|hsla?)\(/;
/** In CSS, a hex colour where a value can start. */
const CSS_HEX = /[:(,\s]#[0-9a-fA-F]{3,8}\b/;
/** In a component, a hex colour opens a string. Text such as `PR #118` is not a finding. */
const TSX_HEX = /['"`]#[0-9a-fA-F]{3,8}\b/;

/** A `//` comment, which is prose. */
const withoutLineComment = (line: string) => line.replace(/(^|\s)\/\/.*$/, '$1');

const offender = (hex: RegExp) => (line: string) => {
  const code = withoutLineComment(line);
  return FUNCTION.test(code) || hex.test(code);
};

const FONT_HOST = /fonts\.(?:googleapis|gstatic)\.com/;

const ROOT = join(SRC, '..');

describe('the colour gate', () => {
  it('finds a hex, an rgb() and an hsl() colour in CSS, and passes a token', () => {
    const css = [
      '.a { }',
      '  color: #c00;',
      '  background: rgb(0 0 0 / 45%);',
      '  border-color: hsl(0 0% 100%);',
      '  /* color: #fff; */',
      '  color: var(--ink);',
    ].join('\n');
    expect(lineOffences(css, offender(CSS_HEX))).toEqual([
      '2: color: #c00;',
      '3: background: rgb(0 0 0 / 45%);',
      '4: border-color: hsl(0 0% 100%);',
    ]);
  });

  it('finds a hex string in a component, and passes a PR number', () => {
    const tsx = ["  const fill = '#3b82f6';", '  <span>PR #118</span>', '  // #fff'].join('\n');
    expect(lineOffences(tsx, offender(TSX_HEX))).toEqual(["1: const fill = '#3b82f6';"]);
  });

  const files = sourceFiles(SRC, ['.css', '.ts', '.tsx'], ['tokens.css'])
    .filter((path) => !/\.(?:test|stories)\.tsx?$/.test(path))
    .map((path) => [relative(SRC, path), path] as const);

  it.each(files)('%s names no colour literal', (_file, path) => {
    const hex = path.endsWith('.css') ? CSS_HEX : TSX_HEX;
    expect(lineOffences(readFileSync(path, 'utf8'), offender(hex))).toEqual([]);
  });
});

describe('the font-host gate', () => {
  const pages = [join(ROOT, 'index.html'), join(ROOT, 'preview.html')];
  const files = [...sourceFiles(SRC, ['.css', '.ts', '.tsx', '.html']), ...pages]
    .filter((path) => !path.endsWith('colours.test.ts'))
    .map((path) => [relative(ROOT, path), path] as const);

  it.each(files)('%s names no font host', (_file, path) => {
    expect(readFileSync(path, 'utf8')).not.toMatch(FONT_HOST);
  });
});
