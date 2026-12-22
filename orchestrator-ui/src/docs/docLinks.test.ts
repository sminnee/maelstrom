import { describe, expect, it } from 'vitest';
import { docLink } from './docLinks';

describe('docLink', () => {
  it.each([
    ['a relative doc', 'guide.md#setup', { kind: 'doc', path: 'docs/guide.md', fragment: 'setup' }],
    ['a heading of this doc', '#setup', { kind: 'doc', path: 'docs/a.md', fragment: 'setup' }],
    ['an escaped path', 'a%20b.md', { kind: 'doc', path: 'docs/a b.md', fragment: '' }],
    ['a repo file', '../src/app.py', { kind: 'file', path: 'src/app.py' }],
    ['a page outside', 'https://example.com', { kind: 'external', href: 'https://example.com' }],
    ['a ref out of the repo', '../../x.md', { kind: 'external', href: '../../x.md' }],
  ])('reads %s', (_name, href, target) => {
    expect(docLink('docs/a.md', href)).toEqual(target);
  });
});
