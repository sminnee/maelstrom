import { readdirSync } from 'node:fs';
import { join } from 'node:path';

/** The app's source root, the directory each gate walks. */
export const SRC = join(__dirname, '..');

/** Each file under `dir` whose name ends with one of `suffixes`, except the names in `exclude`. */
export function sourceFiles(dir: string, suffixes: string[], exclude: string[] = []): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path, suffixes, exclude);
    if (exclude.includes(entry.name)) return [];
    return suffixes.some((suffix) => entry.name.endsWith(suffix)) ? [path] : [];
  });
}

/** The source with each block comment blanked, so prose about `12px` is not a finding. */
export const withoutComments = (source: string) =>
  source.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '));

/** Each line `offends` says is an offence, as `line: text`. Line numbers survive the blanking. */
export const lineOffences = (source: string, offends: (line: string) => boolean): string[] =>
  withoutComments(source)
    .split('\n')
    .flatMap((line, i) => (offends(line) ? [`${i + 1}: ${line.trim()}`] : []));

/**
 * Each line that `offends` finds in a rule block, as `line: text`. A block is the text between
 * a `{` and its `}` with no block inside, split into lines; `offends` gets those lines and
 * returns the index of each offending one. For a rule that two declarations break together.
 */
export function blockOffences(source: string, offends: (block: string[]) => number[]): string[] {
  const blanked = withoutComments(source);
  const lines = blanked.split('\n');
  const found: string[] = [];
  for (const match of blanked.matchAll(/\{([^{}]*)\}/g)) {
    const start = match.index + 1;
    const first = blanked.slice(0, start).split('\n').length - 1;
    for (const i of offends(match[1]!.split('\n'))) {
      found.push(`${first + i + 1}: ${lines[first + i]!.trim()}`);
    }
  }
  return found;
}
