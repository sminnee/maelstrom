import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import EleventyVitePlugin from '@11ty/eleventy-plugin-vite';

// The brand has one source: the app's.
const brand = fileURLToPath(new URL('../orchestrator-ui/brand/', import.meta.url));
const appPublic = fileURLToPath(new URL('../orchestrator-ui/public/', import.meta.url));
// Written by `pnpm capture`, with the captures.
const socialCard = fileURLToPath(new URL('src/social/social-card.png', import.meta.url));

// Under maelstrom the site serves on the worktree's SITE_APP port, and Vite's
// HMR socket on its SITE_HMR port, so several worktrees can serve at once.
const hmrPort = Number(process.env.SITE_HMR_PORT) || undefined;
// Vite answers 403 to a Host header it does not know, so the dev host must be allowed.
const devHost = process.env.DEV_HOST;
// The dev certificate under `dev_https:`. See docs/guide/dev-environments.md, "Serve over HTTPS".
const tlsCert = process.env.DEV_TLS_CERT;
const tlsKey = process.env.DEV_TLS_KEY;
const tls = Boolean(tlsCert && tlsKey);

// The mark's three cuts as a hidden symbol sheet, so each page draws them with
// `<use href="#mark">` and the red arc keeps `var(--seal)`.
function symbolSheet() {
  const svg = readFileSync(`${brand}mark.svg`, 'utf8');
  const symbols = svg.match(/<symbol[\s\S]*<\/symbol>/)?.[0];
  if (!symbols) throw new Error('mark.svg holds no <symbol>');
  return `<svg xmlns="http://www.w3.org/2000/svg" class="symbols" aria-hidden="true">${symbols}</svg>`;
}

// Fixes a response's status: Vite's `send` sets 200 later. Under TLS the
// response is HTTP/2's, whose status lives behind a prototype setter.
function holdStatus(res, status) {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(res), 'statusCode')?.set;
  if (setter) setter.call(res, status);
  else res.statusCode = status;
  Object.defineProperty(res, 'statusCode', { get: () => status, set: () => {} });
  const writeHead = res.writeHead;
  res.writeHead = function (_status, ...args) {
    return writeHead.call(this, status, ...args);
  };
}

// Vite's middleware answers a page it cannot find with a bare 404, before
// Eleventy's server can serve `404.html`. This serves the 404 page there, as
// the host will, with the 404 status.
const notFoundPage = {
  name: 'site-not-found-page',
  apply: 'serve',
  configureServer(server) {
    const root = server.config.root;
    const exists = (rel) => existsSync(path.join(root, rel));
    server.middlewares.use((req, res, next) => {
      let url;
      try {
        url = decodeURIComponent((req.url ?? '/').split('?')[0]);
      } catch {
        return next();
      }
      const page = req.headers.accept?.includes('text/html') && !/^\/(@|\.11ty\/)/.test(url);
      const found = url.endsWith('/')
        ? exists(`${url}index.html`)
        : exists(url) || exists(`${url}.html`) || exists(`${url}/index.html`);
      if (!page || found) return next();
      req.url = '/404.html';
      holdStatus(res, 404);
      next();
    });
  },
};

export default function (eleventyConfig) {
  eleventyConfig.addGlobalData('markSheet', symbolSheet);

  eleventyConfig.addPassthroughCopy('src/assets');
  // The app's favicon set. Not a passthrough copy: a watched path outside
  // `site/` moves Eleventy's watcher root, and an edited page then rebuilds
  // from its cache. Vite copies `public/` as it is, so `/favicon.ico` keeps
  // its name at the root, where browsers ask for it.
  eleventyConfig.on('eleventy.before', ({ directories }) => {
    const out = directories.output;
    mkdirSync(path.join(out, 'public'), { recursive: true });
    mkdirSync(path.join(out, 'assets'), { recursive: true });
    copyFileSync(path.join(appPublic, 'favicon.ico'), path.join(out, 'public/favicon.ico'));
    copyFileSync(path.join(appPublic, 'logo.svg'), path.join(out, 'assets/logo.svg'));
    copyFileSync(
      path.join(appPublic, 'apple-touch-icon.png'),
      path.join(out, 'assets/apple-touch-icon.png'),
    );
    // The social card, with no hash: og:image names it by a fixed absolute URL. The
    // capture script writes it from a served page, so a first serve has none yet.
    // The site gate checks that a build has it.
    if (existsSync(socialCard)) {
      copyFileSync(socialCard, path.join(out, 'public/social-card.png'));
    }
  });

  eleventyConfig.addPlugin(EleventyVitePlugin, {
    // Eleventy's dev server serves the pages; Vite is its middleware.
    serverOptions: {
      // No host is set, so the server listens on every interface and the
      // tailnet reaches it. The port is the worktree's, or nothing: a port
      // that moves breaks the app URL.
      portReassignmentRetryCount: 0,
      https: tls ? { cert: tlsCert, key: tlsKey } : {},
    },
    viteOptions: {
      plugins: [notFoundPage],
      server: {
        allowedHosts: devHost ? [devHost] : undefined,
        https: tls ? { cert: readFileSync(tlsCert), key: readFileSync(tlsKey) } : undefined,
        // Only the port here. The client dials the host it loaded the page from.
        hmr: hmrPort ? { port: hmrPort } : undefined,
        // The stylesheet imports the brand's tokens.css from the app.
        fs: { allow: ['.', brand] },
      },
      build: { assetsDir: 'assets' },
    },
  });

  return {
    dir: { input: 'src', output: 'dist', includes: '_includes', data: '_data' },
    htmlTemplateEngine: 'njk',
    markdownTemplateEngine: 'njk',
  };
}
