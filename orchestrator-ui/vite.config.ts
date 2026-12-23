import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { brotliCompressSync, constants as zlibConstants, gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import postcssGlobalData from '@csstools/postcss-global-data';
import postcssCustomMedia from 'postcss-custom-media';
import type { Plugin } from 'vite';
import { maelJig } from '../vite-plugin-mael-jig/src/plugin';

// Under maelstrom the dev server binds the worktree's FRONTEND port, and HMR
// its FRONTEND_HMR port, so several worktrees can serve at once.
const port = Number(process.env.FRONTEND_PORT) || 5173;
const hmrPort = Number(process.env.FRONTEND_HMR_PORT) || undefined;
// The orchestrator server behind `/api`: REST and the per-agent WebSockets.
// Read here, not by the bundle, so the built app carries no address.
const orchestratorUrl = process.env.ORCHESTRATOR_URL ?? 'http://localhost:8765';
// Vite answers 403 to a Host header it does not know, so the dev host must be allowed.
const devHost = process.env.DEV_HOST;
const allowedHosts = devHost ? [devHost] : undefined;
// The dev certificate under `dev_https:`. See docs/guide/dev-environments.md, "Serve over HTTPS".
const tlsCert = process.env.DEV_TLS_CERT;
const tlsKey = process.env.DEV_TLS_KEY;
const https =
  tlsCert && tlsKey ? { cert: readFileSync(tlsCert), key: readFileSync(tlsKey) } : undefined;
// The change stream dials the orchestrator directly, so the dev server hands
// the bundle its port. Set on `process.env` under vite's own `VITE_` prefix
// rather than through `define`, which would rewrite `import.meta.env` for the
// test runner too. See docs/dev/orchestrator-ui.md.
//
// Dev only. A built page carries no address — the orchestrator would serve it
// same-origin — so `eventsUrl` falls back to a relative URL there.

// The fake mode: `web-fake` sets FAKE_MODE, and every page serves `preview.html`.
// A page is a request that accepts HTML: an app URL can end in `.1`, so the
// path alone cannot tell a page from an asset. See docs/dev/orchestrator-ui.md.
const fakeMode = process.env.FAKE_MODE === '1';
const serveFake: Plugin = {
  name: 'mael-serve-fake',
  configureServer(server) {
    server.middlewares.use((req, _res, next) => {
      const url = req.url ?? '/';
      const page =
        req.headers.accept?.includes('text/html') &&
        !url.startsWith('/api') &&
        !url.startsWith('/preview.html');
      if (page) req.url = `/preview.html${url.includes('?') ? url.slice(url.indexOf('?')) : ''}`;
      next();
    });
  },
};

// Fails the build on a raw custom media query. See docs/dev/orchestrator-ui.md.
const noRawCustomMedia: Plugin = {
  name: 'mael-no-raw-custom-media',
  apply: 'build',
  generateBundle(_options, bundle) {
    for (const [fileName, asset] of Object.entries(bundle)) {
      if (asset.type !== 'asset' || !fileName.endsWith('.css')) continue;
      const match = String(asset.source).match(/@media[^{]*\(--[\w-]+\)/);
      if (match) this.error(`${fileName} holds a raw custom media query: ${match[0]}`);
    }
  },
};

// Writes a `.br` and a `.gz` beside each text file of the build, public files
// included, for the server to send. See docs/dev/orchestrator-server.md, "The built UI".
const COMPRESSED_EXTENSIONS = new Set(['.js', '.css', '.html', '.svg', '.json', '.webmanifest']);
const COMPRESS_MIN_BYTES = 1024;
function compressDir(dir: string): void {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const stat = statSync(path);
    if (stat.isDirectory()) {
      compressDir(path);
    } else if (COMPRESSED_EXTENSIONS.has(extname(name)) && stat.size >= COMPRESS_MIN_BYTES) {
      const source = readFileSync(path);
      writeFileSync(`${path}.gz`, gzipSync(source, { level: 9 }));
      writeFileSync(
        `${path}.br`,
        brotliCompressSync(source, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 11 } }),
      );
    }
  }
}
function compressBuild(): Plugin {
  let outDir = 'dist';
  return {
    name: 'mael-compress-build',
    apply: 'build',
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      compressDir(outDir);
    },
  };
}

export default defineConfig(({ command }) => {
  if (command === 'serve') {
    process.env.VITE_ORCHESTRATOR_PORT = new URL(orchestratorUrl).port;
  }
  return {
    plugins: [
      react(),
      ...(fakeMode ? [serveFake] : []),
      // The jig (CONTEXT.md), on the dev server and Ladle.
      maelJig(),
      noRawCustomMedia,
      compressBuild(),
    ],
    css: {
      postcss: {
        // The layout queries as custom media, defined once for every CSS file.
        // See src/styles/media.css.
        plugins: [
          postcssGlobalData({
            files: [fileURLToPath(new URL('./src/styles/media.css', import.meta.url))],
          }),
          postcssCustomMedia(),
        ],
      },
    },
    server: {
      // Every interface, so the tailnet reaches the dev server and localhost
      // still works. Vite takes one address and Node cannot listen on two, so
      // binding the tailnet alone would cost us localhost. This also serves
      // whatever wifi the machine joins — close that off at the firewall.
      host: true,
      allowedHosts,
      https,
      port,
      strictPort: true,
      // Only the port here. HMR has no host of its own: the client dials the
      // address it loaded the page from, which is the one we want.
      hmr: hmrPort ? { port: hmrPort } : undefined,
      proxy: {
        '/api': { target: orchestratorUrl, ws: true },
      },
    },
    test: {
      // Several worktrees run their suites at once, so one worker per core
      // thrashes on jsdom setup rather than computing. A GitHub runner is two
      // cores, so the default fans the files across them and the slowest one
      // starves: the former single `App.test.tsx` took 19 s on a green run and
      // timed out at 24 s and 28 s on the next two, a different test each
      // time. It is now nine `App.*.test.tsx` files, none of them the outlier
      // that starved, but the cap still earns its place while a runner has two
      // cores.
      poolOptions: { forks: { maxForks: 2 } },
      globals: false,
      // A layout spy left standing leaks into whatever file runs next, and
      // surfaces as an unrelated test failing in file order. Two suites had
      // grown the same `afterEach(vi.restoreAllMocks())` to work around this.
      restoreMocks: true,
      // The same for a stubbed global: a test that fails before its own
      // unstub would leave a fake `location` for every test after it.
      unstubGlobals: true,
      // A cold CI runner is far slower than a dev machine. This ceiling was
      // raised four times chasing flakes that splitting `App.test.tsx` and
      // setting `asyncUtilTimeout` (see src/test/setup.ts) turned out to
      // explain, so it is now provisional: no test waits on it deliberately,
      // and it only bounds a hang. Lower it once CI has run green on the split
      // for a while -- but measure first, because raising it has never once
      // fixed anything here.
      testTimeout: 30_000,
      environment: 'jsdom',
      include: ['src/**/*.test.{ts,tsx}'],
      setupFiles: ['./src/test/setup.ts'],
      css: false,
    },
  };
});
