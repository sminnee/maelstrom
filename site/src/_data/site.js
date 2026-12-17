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
  // The short list below the pillars: one guide each.
  more: [
    {
      title: 'On your phone',
      text: 'On a phone, the desk draws as a list, and an ask can notify you.',
      href: `${repo}/blob/main/docs/guide/multi-agent-workflow.md#notifications-on-your-phone`,
    },
    {
      title: 'Remote hosts',
      text: 'Launch a task on a second machine. Its agents show on your desk.',
      href: `${repo}/blob/main/docs/guide/concepts.md#where-agents-run`,
    },
    {
      title: 'The jig',
      text: 'Write CSS on a page of a dev server, and send it to the agent of its worktree.',
      href: `${repo}/blob/main/docs/guide/jig.md`,
    },
    {
      title: 'Linear, Sentry and GitHub',
      text: 'Agents mirror status to Linear, read Sentry issues, and read the CI of each PR.',
      href: `${repo}/blob/main/docs/guide/integrations.md`,
    },
  ],
  // The social card. Copied with no hash: see eleventy.config.js.
  socialCard: '/social-card.png',
  // The same command as README.md.
  install: `curl -LsSf ${repo}/releases/latest/download/install.sh | sh`,
};
