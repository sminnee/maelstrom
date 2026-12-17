// The link check of the site gate: each internal `href`, `src` and `srcset` URL in a
// built site must resolve to a file, and each fragment to an `id` on its page.
// A link with a scheme or a `//` host is external, and not checked.
//
// Usage: node scripts/check-links.mjs <dir>
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'node-html-parser';

function htmlFiles(dir) {
  return readdirSync(dir, { recursive: true })
    .map((name) => path.join(dir, name))
    .filter((file) => file.endsWith('.html') && statSync(file).isFile());
}

function isExternal(link) {
  return /^[a-z][a-z0-9+.-]*:/i.test(link) || link.startsWith('//');
}

// The file a link names, from the page it is on. A path that ends in `/` is its `index.html`.
function target(root, page, pathPart) {
  const base = pathPart.startsWith('/') ? root : path.dirname(page);
  let file = path.join(base, decodeURIComponent(pathPart));
  if (pathPart.endsWith('/') || (existsSync(file) && statSync(file).isDirectory())) {
    file = path.join(file, 'index.html');
  }
  return file;
}

// The links of one element. Each `srcset` candidate is a URL, then an optional width or density.
function linksOf(el) {
  const srcset = el.getAttribute('srcset') ?? '';
  return [
    el.getAttribute('href'),
    el.getAttribute('src'),
    ...srcset.split(',').map((candidate) => candidate.trim().split(/\s+/)[0]),
  ].filter(Boolean);
}

/** Returns one message for each broken link under `root`. */
export function checkLinks(root) {
  const ids = new Map();
  const idsOf = (file) => {
    if (!ids.has(file)) {
      const doc = parse(readFileSync(file, 'utf8'));
      ids.set(file, new Set(doc.querySelectorAll('[id]').map((el) => el.id)));
    }
    return ids.get(file);
  };

  const errors = [];
  for (const page of htmlFiles(root)) {
    const doc = parse(readFileSync(page, 'utf8'));
    for (const link of doc.querySelectorAll('[href], [src], [srcset]').flatMap(linksOf)) {
      if (isExternal(link)) continue;
      const [beforeHash, fragment] = link.split('#');
      const pathPart = beforeHash.split('?')[0];
      const file = pathPart === '' ? page : target(root, page, pathPart);
      const where = `${path.relative(root, page)}: ${link}`;
      if (!existsSync(file)) {
        errors.push(`${where} names no file`);
      } else if (fragment && file.endsWith('.html') && !idsOf(file).has(decodeURIComponent(fragment))) {
        errors.push(`${where} names no id on ${path.relative(root, file)}`);
      }
    }
  }
  return errors;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = process.argv[2];
  if (!root) {
    console.error('Usage: node scripts/check-links.mjs <dir>');
    process.exit(2);
  }
  const errors = checkLinks(path.resolve(root));
  for (const error of errors) console.error(error);
  if (errors.length > 0) process.exit(1);
  console.log(`Links: all internal links resolve in ${root}`);
}
