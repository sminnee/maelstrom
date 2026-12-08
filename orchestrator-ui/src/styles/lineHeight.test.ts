import { readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { blockOffences, SRC, sourceFiles } from '../test/sourceGate';

/**
 * The line-height gate. A type token that the narrow block of `tokens.css` re-points grows on
 * the phone (the Phone Type Rule), so a fixed line beside it stops growing and the lines touch. A
 * rule that sets one of these sizes sets its line as a ratio, a leading token or a prose row
 * token, which follow the size. The title, block code and the caption do not grow, so a fixed
 * line beside them stays right.
 */

/** Each `--text-*` token that the narrow block of `tokens.css` sets to a new value. */
function growingTokens(): string[] {
  const tokens = readFileSync(join(SRC, 'styles/tokens.css'), 'utf8');
  const narrowStart = tokens.indexOf('@media (--narrow)');
  const values = (css: string) =>
    new Map([...css.matchAll(/--text-([\w-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]));
  const wide = values(tokens.slice(0, narrowStart));
  return [...values(tokens.slice(narrowStart))]
    .filter(([name, value]) => wide.get(name) !== value)
    .map(([name]) => name);
}

const GROWING = growingTokens();
const GROWING_SIZE = new RegExp(`^\\s*font-size\\s*:\\s*var\\(--text-(?:${GROWING.join('|')})\\)`);
const LINE_HEIGHT = /^\s*line-height\s*:\s*(.*)$/;
const FOLLOWS_SIZE =
  /^(?:\d*\.?\d+|calc\(\s*\d*\.?\d+\s*\/\s*\d*\.?\d+\s*\)|var\(--leading-[\w-]+\)|var\(--(?:prose|quiet)-row\)|inherit|normal)(?:\s*!important)?$/;

/** The lines of a block that sets a growing size where a line height is fixed. */
function offends(block: string[]): number[] {
  const declarations = block.map((line) => line.split(';'));
  if (!declarations.some((line) => line.some((d) => GROWING_SIZE.test(d)))) return [];
  return declarations.flatMap((line, i) =>
    line.some((d) => {
      const value = LINE_HEIGHT.exec(d)?.[1];
      return value !== undefined && !FOLLOWS_SIZE.test(value.trim());
    })
      ? [i]
      : [],
  );
}

describe('the line-height gate', () => {
  it('reads the growing sizes from the narrow block of tokens.css', () => {
    expect(GROWING).toEqual(expect.arrayContaining(['small', 'ui', 'label']));
    expect(GROWING).not.toContain('title');
    expect(GROWING).not.toContain('caption');
  });

  it('finds a fixed line beside a growing size, and passes a line that follows the size', () => {
    const css = [
      '.a {',
      '  font-size: var(--text-small);',
      '  line-height: 18px;',
      '}',
      '.b { font-size: var(--text-ui);',
      '  line-height: calc(var(--u) * 2.25); }',
      '.c {',
      '  line-height: var(--line);',
      '  font-size: var(--text-label);',
      '}',
      '.d { font-size: var(--text-small); line-height: 1.3; }',
      '.e { font-size: var(--text-small); line-height: calc(18 / 13); }',
      '.f { font-size: var(--text-small); line-height: var(--leading-small); }',
      '.g { font-size: var(--text-reading); line-height: var(--prose-row); }',
      '.h {',
      '  font-size: var(--text-title);',
      '  line-height: 36px;',
      '}',
      '.i {',
      '  /* line-height: 18px; */',
      '  font-size: var(--text-small);',
      '}',
      '.j { font-size: var(--text-meta); line-height: 16px; }',
    ].join('\n');
    expect(blockOffences(css, offends)).toEqual([
      '3: line-height: 18px;',
      '6: line-height: calc(var(--u) * 2.25); }',
      '8: line-height: var(--line);',
      '23: .j { font-size: var(--text-meta); line-height: 16px; }',
    ]);
  });

  const files = sourceFiles(SRC, ['.css'], ['tokens.css']);
  it.each(files.map((path) => [relative(SRC, path), path] as const))(
    '%s sets each line beside a growing size as a ratio or a token',
    (_file, path) => {
      expect(blockOffences(readFileSync(path, 'utf8'), offends)).toEqual([]);
    },
  );
});
