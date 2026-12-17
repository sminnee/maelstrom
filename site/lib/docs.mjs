// The user docs as site pages. See site/README.md, "The docs pages".
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import GithubSlugger from 'github-slugger';
import MarkdownIt from 'markdown-it';
import { createCssVariablesTheme, createHighlighter } from 'shiki';

// The sets the site renders, in the order the side list shows them.
const SETS = [
  { section: 'guide', dir: 'docs/guide', title: 'Guide' },
  { section: 'reference', dir: 'docs/reference', title: 'Reference' },
];
const CHANGELOG = 'CHANGELOG.md';

// The fence languages of the docs. Shiki's own aliases cover `sh`, `zsh` and `ts`.
const LANGS = ['bash', 'yaml', 'json', 'toml', 'typescript', 'markdown'];

let highlighter;
function shiki() {
  highlighter ??= createHighlighter({
    themes: [createCssVariablesTheme({ name: 'syntax', variablePrefix: '--syntax-' })],
    langs: LANGS,
  });
  return highlighter;
}

/** A heading's text, as GitHub reads it to make the slug. */
function textOf(inline) {
  return (inline.children ?? [])
    .filter((t) => t.type === 'text' || t.type === 'code_inline' || t.type === 'text_special')
    .map((t) => t.content)
    .join('');
}

/**
 * Where a link in a doc goes. `fromPath` is the doc's path from the repository root; `pages`
 * maps the path of each rendered doc (and each docs directory) to its site URL; `repo` is the
 * GitHub URL of the repository. Returns the new href, or throws when a relative link names no
 * file.
 */
function resolveLink({ repoRoot, repo, pages }, fromPath, href) {
  if (/^[a-z][a-z\d+.-]*:/i.test(href) || href.startsWith('//') || href.startsWith('#')) {
    return href;
  }
  const cut = href.search(/[?#]/);
  const rawPath = cut === -1 ? href : href.slice(0, cut);
  const rest = cut === -1 ? '' : href.slice(cut);
  const fragment = rest.includes('#') ? rest.slice(rest.indexOf('#')) : '';
  let target;
  try {
    target = decodeURI(rawPath);
  } catch {
    target = rawPath;
  }
  // GitHub reads a path that starts with `/` from the repository root.
  const resolved = target.startsWith('/')
    ? path.posix.normalize(target.slice(1))
    : path.posix.join(path.posix.dirname(fromPath), target);
  const key = resolved.replace(/\/$/, '') || '.';
  if (pages.has(key)) return pages.get(key) + fragment;
  const file = path.join(repoRoot, key);
  if (key.startsWith('..') || !existsSync(file)) {
    throw new Error(`${fromPath}: ${href} names no file`);
  }
  const kind = statSync(file).isDirectory() ? 'tree' : 'blob';
  return `${repo}/${kind}/main/${key === '.' ? '' : key}${kind === 'blob' ? rest : ''}`;
}

/** The markdown renderer: GitHub's heading ids, rewritten links, and Shiki code. */
function renderer(highlight) {
  const md = new MarkdownIt({
    html: true,
    linkify: false,
    highlight: (code, lang) => {
      if (!lang || !highlight.getLoadedLanguages().includes(lang)) return '';
      return highlight.codeToHtml(code, { lang, theme: 'syntax' });
    },
  });

  // A wide table scrolls in its own box, not the page.
  md.renderer.rules.table_open = () => '<div class="table-wrap"><table>\n';
  md.renderer.rules.table_close = () => '</table></div>\n';

  // Takes the doc's `#` title out of the body, and gives each other heading its id and anchor.
  md.core.ruler.push('doc_headings', (state) => {
    const { env } = state;
    const slugger = new GithubSlugger();
    const tokens = state.tokens;
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      if (token.type !== 'heading_open') continue;
      const inline = tokens[i + 1];
      const text = textOf(inline);
      // Each heading counts, as on GitHub, so a repeated heading takes the next suffix.
      const id = slugger.slug(text);
      if (token.tag === 'h1' && env.title === undefined) {
        env.title = text;
        env.titleHtml = md.renderer.renderInline(inline.children, md.options, env);
        tokens.splice(i, 3);
        i -= 1;
        continue;
      }
      const level = Number(token.tag.slice(1));
      token.attrSet('id', id);
      const anchor = new state.Token('html_inline', '', 0);
      anchor.content = ` <a class="anchor" href="#${id}" aria-label="Link to this heading">#</a>`;
      inline.children.push(anchor);
      if (level <= env.outlineDepth) env.outline.push({ id, text, depth: level - 2 });
    }
  });

  // Points each relative link at the site page or the GitHub file it names.
  md.core.ruler.push('doc_links', (state) => {
    const { env } = state;
    for (const block of state.tokens) {
      for (const token of block.children ?? []) {
        if (token.type !== 'link_open') continue;
        try {
          token.attrSet('href', resolveLink(env, env.sourcePath, token.attrGet('href')));
        } catch (error) {
          env.errors.push(error.message);
        }
      }
    }
  });
  return md;
}

function markdownStems(dir) {
  return readdirSync(dir)
    .filter((name) => name.endsWith('.md'))
    .map((name) => name.slice(0, -3))
    .sort();
}

/**
 * Each page of the docs: the guide, the reference and the changelog, in the order that
 * `order` gives (`{ guide: [{ stem, label, line }], reference: [...] }`). Throws when a doc
 * has no entry in the order, an entry names no doc, or a relative link names no file. `repo`
 * is the GitHub URL that a link to any other repository file goes to.
 */
export async function loadDocs(repoRoot, order, repo) {
  const md = renderer(await shiki());
  // The labels and lines of the order are inline markdown, with no doc rules.
  const inline = new MarkdownIt();
  const errors = [];
  const entries = [];
  for (const set of SETS) {
    const stems = markdownStems(path.join(repoRoot, set.dir));
    const listed = (order[set.section] ?? []).map((entry) => entry.stem);
    for (const stem of stems.filter((s) => !listed.includes(s))) {
      errors.push(`${set.dir}/${stem}.md has no entry in the page order`);
    }
    for (const stem of listed.filter((s) => !stems.includes(s))) {
      errors.push(`the page order names ${set.dir}/${stem}.md, which does not exist`);
    }
    for (const entry of order[set.section] ?? []) {
      entries.push({
        ...entry,
        section: set.section,
        url: `/${set.section}/${entry.stem}/`,
        sourcePath: `${set.dir}/${entry.stem}.md`,
      });
    }
  }
  if (errors.length) throw new Error(errors.join('\n'));
  entries.push({
    section: 'changelog',
    stem: 'changelog',
    label: 'Changelog',
    url: '/changelog/',
    sourcePath: CHANGELOG,
  });

  const pages = new Map(entries.map((entry) => [entry.sourcePath, entry.url]));
  for (const set of SETS) pages.set(set.dir, `/${set.section}/`);

  const docs = entries.map((entry) => {
    const env = {
      repoRoot,
      repo,
      sourcePath: entry.sourcePath,
      pages,
      errors,
      outline: [],
      outlineDepth: entry.section === 'changelog' ? 2 : 3,
    };
    const html = md.render(readFileSync(path.join(repoRoot, entry.sourcePath), 'utf8'), env);
    const labelHtml = inline.renderInline(entry.label);
    return {
      section: entry.section,
      stem: entry.stem,
      url: entry.url,
      label: entry.label,
      labelHtml,
      lineHtml: entry.line ? inline.renderInline(entry.line) : '',
      title: env.title ?? entry.label,
      titleHtml: env.titleHtml ?? labelHtml,
      html,
      outline: env.outline,
      sourcePath: entry.sourcePath,
    };
  });
  if (errors.length) throw new Error(errors.join('\n'));

  const link = (doc) => doc && { url: doc.url, labelHtml: doc.labelHtml };
  docs.forEach((doc, i) => {
    doc.prev = link(docs[i - 1]);
    doc.next = link(docs[i + 1]);
  });

  return {
    pages: docs,
    sections: SETS.map((set) => ({
      section: set.section,
      title: set.title,
      url: `/${set.section}/`,
      pages: docs.filter((doc) => doc.section === set.section),
    })),
    changelog: docs.at(-1),
  };
}
