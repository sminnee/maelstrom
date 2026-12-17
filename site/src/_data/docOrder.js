// The order of the docs pages, as the side list shows them, with the side-list label and the
// line each index page gives the page. It follows README.md's "Documentation" table. A new
// doc needs a row here: the build fails without one.
export default {
  guide: [
    { stem: 'concepts', label: 'Concepts', line: 'What maelstrom is for, and how the pieces fit together' },
    { stem: 'getting-started', label: 'Getting started', line: 'Install → first worktree → first agent session' },
    { stem: 'multi-agent-workflow', label: 'The multi-agent workflow', line: 'The core loop: plan → chain → parallel sessions → PR' },
    { stem: 'worktrees', label: 'Worktrees', line: 'Lifecycle, naming, recycling, close vs remove' },
    { stem: 'listing', label: 'Reading `mael list`', line: 'What each column means, and where each fact comes from' },
    { stem: 'dev-environments', label: 'Dev environments', line: '`services:`, engines, ports, `.env`' },
    { stem: 'tasks', label: 'Tasks', line: 'Tasks, `parent`/`follows`, `load-many`, chains' },
    { stem: 'planning', label: 'Planning', line: 'Linear plan → plan-task → chain → PR' },
    { stem: 'pull-requests', label: 'Pull requests', line: 'The finishing sequence, code review, watching CI' },
    { stem: 'integrations', label: 'Integrations', line: 'Linear, Sentry, Slack, UptimeRobot, GitHub' },
    { stem: 'jig', label: 'The jig', line: "Write CSS on a dev-server page and send it to the worktree's agent" },
    { stem: 'scheduled-work', label: 'Scheduled work', line: 'Templates, cron, build triggers, the scheduler' },
    { stem: 'troubleshooting', label: 'Troubleshooting', line: '`project check`, `reconcile`, `session list`, common failures' },
  ],
  reference: [
    { stem: 'cli', label: 'CLI', line: 'Every command and flag' },
    { stem: 'configuration', label: 'Configuration', line: 'Both config files, every key' },
    { stem: 'environment', label: 'Environment variables', line: 'Everything read and set' },
  ],
};
