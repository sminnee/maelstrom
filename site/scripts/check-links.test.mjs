import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./check-links.mjs', import.meta.url));

const roots = [];
after(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));

// A built site of hand-written pages: { 'guide/index.html': '<a …>' }.
function site(files) {
  const root = mkdtempSync(path.join(tmpdir(), 'check-links-'));
  roots.push(root);
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), body);
  }
  return root;
}

function run(root) {
  try {
    execFileSync(process.execPath, [script, root], { stdio: 'pipe' });
    return { code: 0, stderr: '' };
  } catch (error) {
    return { code: error.status, stderr: error.stderr.toString() };
  }
}

test('a link to a directory with an index.html passes', () => {
  const root = site({
    'index.html': '<a href="/guide/">Guide</a><a href="guide">Guide</a>',
    'guide/index.html': '<p>Guide</p>',
  });
  assert.deepEqual(run(root), { code: 0, stderr: '' });
});

test('each broken link fails, and is named with its page', () => {
  const root = site({
    'index.html': '<a href="/reference/">Reference</a><img src="/assets/desk.png" alt="">',
  });
  assert.deepEqual(run(root), {
    code: 1,
    stderr: 'index.html: /reference/ names no file\nindex.html: /assets/desk.png names no file\n',
  });
});

test('each URL of a srcset is checked', () => {
  const root = site({
    'index.html':
      '<picture><source srcset="/a-dark.webp, /a-dark@2x.webp 2x" media="(prefers-color-scheme: dark)">' +
      '<img src="/a.webp" srcset="/a.webp 1x, /gone.webp 2x" alt=""></picture>',
    'a.webp': '',
    'a-dark.webp': '',
  });
  assert.deepEqual(run(root), {
    code: 1,
    stderr: 'index.html: /a-dark@2x.webp names no file\nindex.html: /gone.webp names no file\n',
  });
});

test('a relative link resolves from the directory of its page', () => {
  const root = site({
    'guide/install/index.html': '<a href="../">Guide</a><a href="setup%20notes.html?v=1">Notes</a><a href="setup.html">Setup</a>',
    'guide/index.html': '<p>Guide</p>',
    'guide/install/setup notes.html': '<p>Notes</p>',
  });
  assert.deepEqual(run(root), {
    code: 1,
    stderr: `${path.join('guide', 'install', 'index.html')}: setup.html names no file\n`,
  });
});

test('a fragment must match an id on the target page', () => {
  const root = site({
    'index.html':
      '<a href="/guide/#install">Install</a><a href="/guide/?x=1#gone">Gone</a>' +
      '<a href="/guide/#setup">Setup</a><a href="#main">Skip</a><main id="main"></main>',
    'guide/index.html': '<h2 id="setup">Setup</h2>',
  });
  assert.deepEqual(run(root), {
    code: 1,
    stderr:
      'index.html: /guide/#install names no id on guide/index.html\n' +
      'index.html: /guide/?x=1#gone names no id on guide/index.html\n',
  });
});

test('an external link, a // host and a mailto: are not checked', () => {
  const root = site({
    'index.html':
      '<a href="https://github.com/x">GitHub</a><a href="//cdn.example/x.js">CDN</a><a href="mailto:a@b.c">Mail</a>',
  });
  assert.deepEqual(run(root), { code: 0, stderr: '' });
});
