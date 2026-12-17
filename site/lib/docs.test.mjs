import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { loadDocs } from './docs.mjs';

const roots = [];
after(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));

const github = 'https://github.com/o/r';
const blob = `${github}/blob/main`;
const tree = `${github}/tree/main`;

// A repository of hand-written docs: { 'docs/guide/a.md': '# A' }. Each set has a doc and the
// changelog exists unless the files give their own.
function repo(files) {
  const root = mkdtempSync(path.join(tmpdir(), 'docs-'));
  roots.push(root);
  const all = {
    'docs/guide/a.md': '# A\n',
    'docs/reference/cli.md': '# CLI\n',
    'CHANGELOG.md': '# Changelog\n',
    ...files,
  };
  for (const [name, body] of Object.entries(all)) {
    if (body === null) continue;
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), body);
  }
  return root;
}

const entry = (stem) => ({ stem, label: stem.toUpperCase(), line: `About ${stem}` });
const order = { guide: [entry('a')], reference: [entry('cli')] };

async function page(files, url, docOrder = order) {
  const docs = await loadDocs(repo(files), docOrder, github);
  return docs.pages.find((doc) => doc.url === url);
}

const hrefs = (html) => [...html.matchAll(/<a href="([^"]*)"/g)].map((m) => m[1]);

test('each doc has its page at its section URL, in the set order', async () => {
  const root = repo({ 'docs/guide/b.md': '# B\n' });
  const docs = await loadDocs(root, { guide: [entry('b'), entry('a')], reference: [entry('cli')] }, github);
  assert.deepEqual(
    docs.pages.map((doc) => doc.url),
    ['/guide/b/', '/guide/a/', '/reference/cli/', '/changelog/'],
  );
  assert.deepEqual(
    docs.sections.map((s) => [s.url, s.pages.map((doc) => doc.url)]),
    [
      ['/guide/', ['/guide/b/', '/guide/a/']],
      ['/reference/', ['/reference/cli/']],
    ],
  );
});

test('a doc with no entry in the order fails, and so does an entry with no file', async () => {
  const root = repo({ 'docs/guide/b.md': '# B\n' });
  await assert.rejects(loadDocs(root, { guide: [entry('a'), entry('gone')], reference: [entry('cli')] }, github), {
    message:
      'docs/guide/b.md has no entry in the page order\n' +
      'the page order names docs/guide/gone.md, which does not exist',
  });
});

test('the title is the first heading, and the body leaves it out', async () => {
  const doc = await page({ 'docs/guide/a.md': '# Reading `mael list`\n\nThe text.\n' }, '/guide/a/');
  assert.equal(doc.title, 'Reading mael list');
  assert.equal(doc.titleHtml, 'Reading <code>mael list</code>');
  assert.equal(doc.html, '<p>The text.</p>\n');
});

test('a doc with no heading takes its label from the order as its title', async () => {
  const doc = await page({ 'docs/guide/a.md': 'The text.\n' }, '/guide/a/', {
    guide: [{ stem: 'a', label: 'Reading `mael list`' }],
    reference: [entry('cli')],
  });
  assert.equal(doc.titleHtml, 'Reading <code>mael list</code>');
  assert.equal(doc.labelHtml, 'Reading <code>mael list</code>');
});

test("each heading has GitHub's id and an anchor, and a repeated heading counts up", async () => {
  const doc = await page(
    { 'docs/guide/a.md': '# A\n\n## Set `hosts:` up\n\n## Notes\n\n#### Notes\n' },
    '/guide/a/',
  );
  assert.equal(
    doc.html,
    '<h2 id="set-hosts-up">Set <code>hosts:</code> up <a class="anchor" href="#set-hosts-up" aria-label="Link to this heading">#</a></h2>\n' +
      '<h2 id="notes">Notes <a class="anchor" href="#notes" aria-label="Link to this heading">#</a></h2>\n' +
      '<h4 id="notes-1">Notes <a class="anchor" href="#notes-1" aria-label="Link to this heading">#</a></h4>\n',
  );
});

test("the outline lists level 2 and 3; the changelog's lists level 2", async () => {
  const body = '# T\n\n## One\n\n### Two\n\n#### Three\n';
  const docs = await loadDocs(repo({ 'docs/guide/a.md': body, 'CHANGELOG.md': body }), order, github);
  assert.deepEqual(docs.pages[0].outline, [
    { id: 'one', text: 'One', depth: 0 },
    { id: 'two', text: 'Two', depth: 1 },
  ]);
  assert.deepEqual(docs.changelog.outline, [{ id: 'one', text: 'One', depth: 0 }]);
});

test('a link to a rendered doc goes to its page, with its fragment', async () => {
  const doc = await page(
    {
      'docs/guide/a.md':
        '# A\n\n[cli](../reference/cli.md#flags) [self](a.md) [here](#top) [web](https://x.dev/a.md) [log](../../CHANGELOG.md) [all](../guide/)\n',
    },
    '/guide/a/',
  );
  assert.deepEqual(hrefs(doc.html), [
    '/reference/cli/#flags',
    '/guide/a/',
    '#top',
    'https://x.dev/a.md',
    '/changelog/',
    '/guide/',
  ]);
});

test('a link to another repository file goes to GitHub; a directory goes to its tree', async () => {
  const doc = await page(
    {
      'docs/guide/a.md':
        '# A\n\n[glossary](../../CONTEXT.md#task) [dev](../dev/) [root](/CONTEXT.md) [raw](../../CONTEXT.md?plain=1#task)\n',
      'CONTEXT.md': '# Context\n',
      'docs/dev/ci.md': '# CI\n',
    },
    '/guide/a/',
  );
  assert.deepEqual(hrefs(doc.html), [
    `${blob}/CONTEXT.md#task`,
    `${tree}/docs/dev`,
    `${blob}/CONTEXT.md`,
    `${blob}/CONTEXT.md?plain=1#task`,
  ]);
});

test('a link from the changelog resolves from the repository root', async () => {
  const doc = await page(
    {
      'CHANGELOG.md': '# Changelog\n\n[cli](docs/reference/cli.md#flags) [ci](docs/dev/ci.md)\n',
      'docs/dev/ci.md': '# CI\n',
    },
    '/changelog/',
  );
  assert.deepEqual(hrefs(doc.html), ['/reference/cli/#flags', `${blob}/docs/dev/ci.md`]);
});

test('a link to a missing file fails, naming the doc and the link', async () => {
  const root = repo({ 'docs/guide/a.md': '# A\n\n[gone](../dev/gone.md) [up](../../../x.md)\n' });
  await assert.rejects(loadDocs(root, order, github), {
    message: 'docs/guide/a.md: ../dev/gone.md names no file\ndocs/guide/a.md: ../../../x.md names no file',
  });
});

test('a bash fence is coloured with the code tokens; an unknown language is plain', async () => {
  const doc = await page(
    { 'docs/guide/a.md': '# A\n\n```bash\necho hi # note\n```\n\n```nope\n<x>\n```\n' },
    '/guide/a/',
  );
  const [bash, plain] = doc.html.split('</pre>');
  assert.match(bash, /<span style="color:var\(--syntax-token-comment\)">/);
  assert.doesNotMatch(bash, /#[\da-f]{6}/i);
  assert.equal(plain, '\n<pre><code class="language-nope">&lt;x&gt;\n</code>');
});

test('previous and next follow the order across guide, reference and changelog', async () => {
  const docs = await loadDocs(repo({}), order, github);
  assert.deepEqual(
    docs.pages.map((doc) => [doc.prev?.url ?? null, doc.next?.url ?? null]),
    [
      [null, '/reference/cli/'],
      ['/guide/a/', '/changelog/'],
      ['/reference/cli/', null],
    ],
  );
});
