// The facts every page reads. The guide, reference and changelog live on
// GitHub until the site renders them (task 4hvn.3).
const repo = 'https://github.com/sminnee/maelstrom';

export default {
  url: 'https://maelstrom.sminn.ee',
  title: 'Maelstrom',
  support:
    'Maelstrom runs several Claude Code agents at once, each in its own worktree, and shows every one on a single canvas. You see what works, what waits on you, and what comes next.',
  repo,
  guide: `${repo}/tree/main/docs/guide`,
  reference: `${repo}/tree/main/docs/reference`,
  changelog: `${repo}/blob/main/CHANGELOG.md`,
  licence: `${repo}/blob/main/LICENSE`,
  // The social card. Copied with no hash: see eleventy.config.js.
  socialCard: '/social-card.png',
  // The same command as README.md.
  install: `curl -LsSf ${repo}/releases/latest/download/install.sh | sh`,
};
