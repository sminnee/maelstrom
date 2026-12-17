// Makes the site's captures of the real UI, and its social card: `pnpm --dir site capture`.
// site/README.md says what it needs and what it writes.
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const site = fileURLToPath(new URL("..", import.meta.url));
const root = path.dirname(site);
const out = path.join(site, "src/assets/captures");
const social = path.join(site, "src/social");
// The 1x size of each capture, for the width and height of its <img>.
const sizesFile = path.join(site, "src/_data/captures.json");
const SESSION = "site-capture";
const WAIT_MS = 15_000;
const SCALE = 2;

// The rect of the canvas view, the frame each crop stays inside.
const VIEW = `document.querySelector('[data-testid="canvas-view"]').getBoundingClientRect()`;

// The rect of an element and every element inside it: a node's card is outside its own box.
const DEEP = `const deep = (e) => [e, ...e.querySelectorAll('*')]
  .map((d) => d.getBoundingClientRect())
  .filter((r) => r.width > 0 && r.height > 0)
  .reduce((a, r) => ({
    left: Math.min(a.left, r.left), top: Math.min(a.top, r.top),
    right: Math.max(a.right, r.right), bottom: Math.max(a.bottom, r.bottom),
  }));`;

/** The rect of one project's lane: from its head down to the foot of its lowest node. Null for an empty lane. */
const lane = (id) => `(() => {
  ${DEEP}
  const view = ${VIEW};
  const top = document.querySelector('[data-lane="${id}"]').getBoundingClientRect().top;
  const next = [...document.querySelectorAll('[data-testid="lane"]')]
    .map((h) => h.getBoundingClientRect().top)
    .filter((t) => t > top + 1)
    .sort((a, b) => a - b)[0] ?? view.bottom;
  const nodes = [...document.querySelectorAll('[data-testid="task-node"]')]
    .filter((n) => { const t = n.getBoundingClientRect().top; return t > top && t < next; });
  if (nodes.length === 0) return null;
  const bottom = Math.min(Math.max(...nodes.map((n) => deep(n).bottom)) + 24, view.bottom);
  return { x: view.left, y: top - 16, width: view.width, height: bottom - top + 16 };
})()`;

// The Decision's card and the node it grows from, with a margin.
const DECISION = `(() => {
  ${DEEP}
  const card = document.querySelector('[data-testid="decision"]').closest('[role="dialog"]');
  const node = document.querySelector('[data-testid="task-node"][data-expanded]');
  const rects = [card, node].map(deep);
  const pad = 32;
  const left = Math.min(...rects.map((r) => r.left)) - pad;
  const top = Math.min(...rects.map((r) => r.top)) - pad;
  const right = Math.max(...rects.map((r) => r.right)) + pad;
  const bottom = Math.max(...rects.map((r) => r.bottom)) + pad;
  return { x: left, y: top, width: right - left, height: bottom - top };
})()`;

/**
 * Each capture: the scenario it opens, the element that says the view is drawn,
 * whether it fits the desk to the width, and the crop (null for the viewport).
 */
const CAPTURES = [
  {
    name: "desk",
    scenario: "site",
    ready: '[data-testid="lane"]',
    fit: true,
    crop: null,
    viewport: [1920, 900],
  },
  {
    name: "lane",
    scenario: "site",
    ready: '[data-testid="lane"]',
    fit: true,
    crop: lane("riverbend"),
    viewport: [1920, 900],
  },
  {
    name: "follows",
    scenario: "site",
    ready: '[data-testid="lane"]',
    fit: true,
    crop: lane("northwind"),
    viewport: [1920, 900],
  },
  {
    name: "decision",
    scenario: "site-decision",
    ready: '[data-testid="decision"]',
    fit: false,
    crop: DECISION,
    viewport: [1920, 1500],
  },
];

class CaptureError extends Error {}

function fail(message) {
  throw new CaptureError(message);
}

function need(tool, args) {
  try {
    execFileSync(tool, args, { stdio: "ignore" });
  } catch {
    fail(
      `${tool} is not installed, or does not run. Install it, then run the capture again.`,
    );
  }
}

function browser(...args) {
  return execFileSync("agent-browser", ["--session", SESSION, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

const sleep = (ms) =>
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Polls until `expression` is truthy in the page, for at most WAIT_MS. */
function poll(expression) {
  const end = Date.now() + WAIT_MS;
  while (Date.now() < end) {
    if (browser("eval", `!!(${expression})`) === "true") return true;
    sleep(250);
  }
  return false;
}

/** Waits for `selector`, or stops the script with the view's name. */
function waitFor(selector, what) {
  const found = `document.querySelector(${JSON.stringify(selector)})`;
  if (poll(found)) return;
  // A first load can stall while Vite optimises its dependencies: reload once.
  browser("reload");
  if (!poll(found))
    fail(`${what}: ${selector} did not appear in ${WAIT_MS / 1000} s.`);
}

function readEnv() {
  const env = {};
  for (const line of readFileSync(path.join(root, ".env"), "utf8").split(
    "\n",
  )) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
  return env;
}

function serviceUrl(env, portVar) {
  const port = env[portVar];
  if (!port)
    fail(
      `.env has no ${portVar}. Run \`mael env reset\`, then run the capture again.`,
    );
  // The services serve TLS on the same rule: see eleventy.config.js.
  const scheme = env.DEV_TLS_CERT && env.DEV_TLS_KEY ? "https" : "http";
  return `${scheme}://${env.DEV_HOST || "localhost"}:${port}`;
}

/** Opens the fake mode's scenario index and reads the scenario's URL from its link. */
function scenarioUrl(fake, scenario) {
  browser("open", `${fake}/`);
  const link = `a[href^="/scenario/${scenario}/"]`;
  waitFor(link, `the scenario index (${scenario})`);
  return (
    fake +
    JSON.parse(
      browser(
        "eval",
        `document.querySelector(${JSON.stringify(link)}).getAttribute('href')`,
      ),
    )
  );
}

/** Writes one capture to `work`, and returns its size at 1x. */
function capture(fake, work, entry, scheme) {
  const [width, height] = entry.viewport;
  browser("set", "viewport", String(width), String(height), String(SCALE));
  browser("set", "media", scheme);
  browser("open", scenarioUrl(fake, entry.scenario));
  waitFor(entry.ready, entry.name);
  if (entry.fit) browser("click", 'button[aria-label="Fit the width"]');
  // The card grows and the zoom eases: let both settle.
  browser("wait", "800");
  const png = path.join(work, `${entry.name}-${scheme}.png`);
  browser("screenshot", png);
  const args = [png];
  if (entry.crop) {
    const r = JSON.parse(browser("eval", entry.crop));
    if (!r) fail(`${entry.name}: the crop found nothing to frame.`);
    const px = (v) => Math.round(v * SCALE);
    args.push(
      "-crop",
      `${px(r.width)}x${px(r.height)}+${px(r.x)}+${px(r.y)}`,
      "+repage",
    );
  }
  const webp = path.join(work, `${entry.name}-${scheme}.webp`);
  execFileSync("magick", [...args, "-quality", "90", webp]);
  const [w, h] = execFileSync(
    "magick",
    ["identify", "-format", "%w %h", webp],
    { encoding: "utf8" },
  )
    .split(" ")
    .map(Number);
  return { width: Math.round(w / SCALE), height: Math.round(h / SCALE) };
}

function main() {
  need("agent-browser", ["--version"]);
  need("magick", ["-version"]);

  for (const service of ["web-fake", "site"]) {
    execFileSync("mael", ["env", "start", service], {
      cwd: root,
      stdio: "inherit",
    });
  }
  const env = readEnv();
  const fake = serviceUrl(env, "FAKE_FRONTEND_PORT");
  const siteUrl = serviceUrl(env, "SITE_APP_PORT");

  mkdirSync(out, { recursive: true });
  mkdirSync(social, { recursive: true });
  const work = mkdtempSync(path.join(tmpdir(), "site-capture-"));
  try {
    const sizes = {};
    for (const entry of CAPTURES) {
      // Both schemes draw the same layout, so the light one gives the size.
      sizes[entry.name] = capture(fake, work, entry, "light");
      capture(fake, work, entry, "dark");
    }
    // Only a full set replaces the captures, so each one keeps its size in captures.json.
    for (const entry of CAPTURES) {
      for (const scheme of ["light", "dark"]) {
        const name = `${entry.name}-${scheme}.webp`;
        copyFileSync(path.join(work, name), path.join(out, name));
        console.log(`wrote ${path.relative(root, path.join(out, name))}`);
      }
    }
    writeFileSync(sizesFile, `${JSON.stringify(sizes, null, 2)}\n`);
    console.log(`wrote ${path.relative(root, sizesFile)}`);
    // The social card reads the desk capture, so it comes last.
    browser("set", "viewport", "1200", "630", "1");
    browser("set", "media", "light");
    browser("open", `${siteUrl}/social-card/`);
    waitFor(".social-card img", "the social card");
    if (!poll(`document.querySelector('.social-card img').complete`))
      fail("the social card image did not load.");
    const card = path.join(social, "social-card.png");
    browser("screenshot", card);
    console.log(`wrote ${path.relative(root, card)}`);
  } finally {
    rmSync(work, { recursive: true, force: true });
    try {
      browser("close");
    } catch {
      // The session is gone already.
    }
  }
}

try {
  main();
} catch (error) {
  if (!(error instanceof CaptureError)) throw error;
  console.error(`capture: ${error.message}`);
  process.exitCode = 1;
}
