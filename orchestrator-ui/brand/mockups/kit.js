// The shared parts of the mockups: the icons, the node shapes, the look of each kind of fact,
// the model of the desk and the rows of a transcript. Each page draws its views with these.
import { zones, projects, worktrees, tasks, session } from './desk-data.js';

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
export const esc = (text) => String(text).replace(/[&<>"]/g, (c) => ESCAPES[c]);
export const rich = (text) => esc(text).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');

/** The state of a page is its URL hash, so a URL names a state. */
export function hashState(defaults) {
  const read = () => ({
    ...defaults,
    ...Object.fromEntries(new URLSearchParams(location.hash.slice(1))),
  });
  const set = (patch) => {
    const next = { ...read(), ...patch };
    const params = new URLSearchParams();
    for (const key of Object.keys(defaults)) {
      if (next[key] !== defaults[key]) params.set(key, next[key]);
    }
    location.hash = params.toString();
  };
  return { read, set };
}

/** Sets the scheme, and marks the open option of each switch of the rig. */
export function drawRig(state) {
  document.documentElement.className = `scheme-${state.scheme}`;
  for (const group of document.querySelectorAll('.rig-group')) {
    for (const link of group.querySelectorAll('a[data-value]')) {
      link.classList.toggle('on', state[group.dataset.key] === link.dataset.value);
    }
  }
}

// ---- Icons: one small set, drawn as lines in the text colour ----

export const ICONS = {
  branch:
    '<circle cx="6" cy="5" r="2.2"/><circle cx="6" cy="19" r="2.2"/><circle cx="18" cy="7" r="2.2"/><path d="M6 7.2v9.6M18 9.2c0 5-12 3-12 7.6"/>',
  pr: '<circle cx="6" cy="6" r="2.2"/><circle cx="6" cy="18" r="2.2"/><circle cx="18" cy="18" r="2.2"/><path d="M6 8.2v7.6M18 15.8V10a3 3 0 0 0-3-3h-3M14 4.5 11.5 7 14 9.5"/>',
  changes: '<path d="M5 4h9l5 5v11H5zM9.5 12.5h5M12 10v5M9.5 17.5h5"/>',
  sync: '<path d="M4 12a8 8 0 0 1 13.7-5.7L20 8.5M20 4v4.5h-4.5M20 12a8 8 0 0 1-13.7 5.7L4 15.5M4 20v-4.5h4.5"/>',
  more: '<circle class="dot" cx="5" cy="12" r="1.6"/><circle class="dot" cx="12" cy="12" r="1.6"/><circle class="dot" cx="19" cy="12" r="1.6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  fit: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  filter: '<path d="M4 6h16M7 12h10M10 18h4"/>',
  search: '<circle cx="11" cy="11" r="6"/><path d="m20 20-4.5-4.5"/>',
  stop: '<rect x="7" y="7" width="10" height="10" rx="1.5"/>',
  attach:
    '<path d="M20 11.5 12.4 19a5 5 0 0 1-7-7l7.8-7.8a3.3 3.3 0 0 1 4.7 4.7L10 16.7a1.7 1.7 0 0 1-2.4-2.4l7-7"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/>',
  send: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  terminal: '<path d="m5 7 5 5-5 5M13 17h6"/>',
  warn: '<path d="M12 4 21 19H3zM12 10v4M12 16.6v.4"/>',
  graph:
    '<path d="M3 8h7l5 8h6"/><circle class="dot" cx="6" cy="8" r="2"/><circle class="dot" cx="18" cy="16" r="2"/>',
  kanban: '<path d="M5 5v14M12 5v8M19 5v11"/>',
  list: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  doc: '<path d="M6 3h8l4 4v14H6zM9 12h6M9 16h6"/>',
  session: '<path d="M4 5h16v11H9l-5 4z"/>',
  gauge: '<path d="M4 16a8 8 0 0 1 16 0M12 16l4-5"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  play: '<path d="M8 5.5v13l10-6.5z"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4"/>',
  merge:
    '<circle cx="6" cy="5" r="2.2"/><circle cx="6" cy="19" r="2.2"/><circle cx="18" cy="13" r="2.2"/><path d="M6 7.2v9.6M6 7.2c0 4 4 5.8 9.8 5.8"/>',
  external: '<path d="M14 5h5v5M19 5l-8 8M11 6H5v13h13v-6"/>',
  comm: '<path d="M4 10v4h3l8 4V6l-8 4zM18 9.5a4 4 0 0 1 0 5M8 14.5V19"/>',
  bell: '<path d="M6 17V11a6 6 0 0 1 12 0v6l1.5 2h-15zM10 21h4"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  back: '<path d="m15 5-7 7 7 7"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  comment: '<path d="M5 5h14v10h-8l-4 4v-4H5z"/>',
  pin: '<path d="M9 4h6l-1 6 3 3H7l3-3zM12 13v7"/>',
  file: '<path d="M6 3h8l4 4v14H6zM14 3v4h4"/>',
  history: '<path d="M4 12a8 8 0 1 0 2.5-5.8L4 8.5M4 4v4.5h4.5M12 8v4.5l3 2"/>',
};

export const glyph = (name, size = 16) =>
  `<svg class="glyph" width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;

// ---- The model ----

export const worktreeByKey = new Map(worktrees.map((w) => [w.key, w]));
export const waits = (t) => t.state === 'attention' || t.state === 'unanswered';
export const isLive = (t) => t.state === 'working' || waits(t);
const RANK = { attention: 0, unanswered: 1, working: 2 };
export const byRank = (a, b) => (RANK[a.state] ?? 3) - (RANK[b.state] ?? 3);
const zoneIndex = Object.fromEntries(zones.map((zone, i) => [zone.id, i]));

export function buildModel(sessionState = 'works') {
  const all = tasks.map((t) => ({ ...t }));
  if (sessionState !== 'works') {
    // In the second session state, the open session waits on a plan review.
    Object.assign(
      all.find((t) => t.id === session.task),
      {
        state: 'attention',
        phase: 'plan',
        wait: session.decision.wait,
        note: 'The plan is ready. Read it, then approve it or ask for changes.',
      },
    );
  }
  const lanes = projects.map((project, index) => {
    const mine = all.filter((t) => t.project === project.id);
    const owned = worktrees.filter((w) => w.project === project.id);
    // A worktree with no task, or with done tasks only, can close. It is not a node.
    const closable = owned.filter((w) =>
      mine.filter((t) => t.worktree === w.key).every((t) => t.state === 'done'),
    );
    const closableKeys = new Set(closable.map((w) => w.key));
    const nodes = mine.filter((t) => !closableKeys.has(t.worktree));
    return {
      ...project,
      colour: `var(--lane-${(index % 5) + 1})`,
      dashed: index >= 5,
      labelOnColour: index % 5 === 1 || index % 5 === 4, // Lamp and Spray only.
      tasks: nodes,
      closable,
    };
  });
  const onDesk = lanes.flatMap((lane) => lane.tasks);
  return { all, lanes, onDesk, byId: new Map(all.map((t) => [t.id, t])) };
}

export function closeReason(w) {
  if (w.pr?.[1] === 'merged') return `#${w.pr[0]} merged`;
  if (!w.branch) return w.dirty ? `detached, ${w.dirty} dirty` : 'detached';
  return w.dirty ? `no task, ${w.dirty} dirty` : 'no task';
}

// ---- The metadata key: each kind of fact has one look, everywhere ----

/** A worktree is a chip with the dashed outline of the worktree box. */
export function worktreeChip(w) {
  const host = w.host ? `<span class="host">${esc(w.host)}</span>` : '';
  return `<span class="wt-chip">${host}${esc(w.name)}</span>`;
}

export const taskId = (id) => `<span class="task-id">${esc(id)}</span>`;
export const branchRef = (w) =>
  `<span class="branch">${glyph('branch', 13)}${esc(w.branch ?? 'detached')}</span>`;
export const prRef = (w) =>
  w?.pr ? `<span class="pr-ref">${glyph('pr', 13)}${w.pr[0]}</span>` : '';
/** A comm shows as its Comm codename. */
export const commRef = (t) =>
  t.comm ? `<span class="comm">${glyph('comm', 13)}${esc(t.comm)}</span>` : '';
export const trouble = (t) =>
  t.trouble ? `<span class="trouble">${glyph('warn', 13)}${esc(t.trouble)}</span>` : '';

/** The state words of a live node, in plain text. */
export function stateWords(t) {
  if (t.state === 'attention') return `<span class="needs">${esc(t.wait)}</span>`;
  if (t.state === 'unanswered') return `<span>Unanswered · ${esc(t.since)}</span>`;
  return `<span>${t.free ? 'Free agent' : `${t.phase[0].toUpperCase()}${t.phase.slice(1)}`}</span>`;
}

// ---- Shapes ----
// The outline is the stage: a circle before the PR, a square after it.
// The mark inside is the agent: none, a dot when it lives, a bar when it stopped.
// A ring round the node waits on the user: Ink for an unanswered agent, Seal for an attention
// item. A small solid square is done.

export function shape(t, size = 20, selected = false) {
  const r = size / 2;
  const sw = size >= 18 ? 4.5 : 3;
  const a = r - sw / 2;
  const square = t.zone === 'built';
  const outline = (grow) =>
    square
      ? `<rect x="${-a - grow}" y="${-a - grow}" width="${2 * (a + grow)}" height="${2 * (a + grow)}"/>`
      : `<circle r="${a + grow}"/>`;
  const pip = `<circle class="pip" r="${r * 0.32}"/>`;
  let body;
  if (t.state === 'done') {
    body = `<rect class="solid" x="${-r * 0.42}" y="${-r * 0.42}" width="${r * 0.84}" height="${r * 0.84}"/>`;
  } else if (waits(t)) {
    body = `<g class="ring">${outline(5.5)}</g>${outline(0)}${pip}`;
  } else if (t.state === 'working') {
    body = outline(0) + pip;
  } else if (t.state === 'stopped') {
    body = `${outline(0)}<path class="bar" d="M${-a * 0.42} 0H${a * 0.42}"/>`;
  } else {
    body = outline(0);
  }
  const tone = isLive(t) ? 'loud' : t.zone === 'built' ? 'plain' : 'quiet';
  return `<g class="node ${tone} s-${t.state}${selected ? ' sel' : ''}" style="--sw:${sw}px">${body}</g>`;
}

export function icon(t, size = 20, selected = false) {
  const box = size + 14;
  return `<svg class="ico" width="${box}" height="${box}" viewBox="${-box / 2} ${-box / 2} ${box} ${box}" aria-hidden="true">${shape(t, size, selected)}</svg>`;
}

export function laneHead(lane) {
  const name = esc(lane.id);
  return lane.labelOnColour
    ? `<span class="lane-block named" style="background:${lane.colour}">${name}</span>`
    : `<span class="lane-block" style="background:${lane.colour}"></span><span class="lane-name">${name}</span>`;
}

/** The text of a node. A node that works or waits is a card. Each other node is one quiet title. */
export function nodeText(t, boxed = false) {
  const w = worktreeByKey.get(t.worktree);
  if (!isLive(t)) {
    return `<div class="quiet-title">${trouble(t)}${esc(t.title)}</div>${commRef(t)}`;
  }
  const facts = [stateWords(t), boxed && t.zone === 'built' ? '' : prRef(w), trouble(t), commRef(t)]
    .filter(Boolean)
    .join('');
  return (
    `<div class="card-title">${esc(t.title)}</div><div class="facts">${facts}</div>` +
    (t.note ? `<div class="card-note">${esc(t.note)}</div>` : '')
  );
}

// ---- The panel: the session of the open task ----

/** A line of code, with its syntax marks. */
export const codeLine = (text) =>
  esc(text).replace(/&lt;(\/?)([knsc])&gt;/g, (_, close, tag) =>
    close ? '</span>' : `<span class="${tag}">`,
  );

/** A link to a task, as a card. */
export const taskRefCard = (id, title) =>
  `<div class="ref-card">${icon({ zone: 'queued', state: 'queued' }, 12)}<b>${esc(title)}</b>${taskId(id)}</div>`;

/**
 * The foot of a session. The Decision takes the place of the composer: the agent takes no other
 * message while it waits. A dismissed Decision is one row above the composer.
 * `said` is the count of things the agent said that the Decision shows.
 */
export function sessionFoot(sessionState, said = 3) {
  const { decision } = session;
  if (sessionState === 'asks') {
    return (
      `<div class="decision"><div class="x-head"><span class="eyebrow needs">${esc(decision.wait)}</span>` +
      `<span class="tool-btn" data-session="later" title="Answer later">${glyph('close')}</span></div>` +
      decision.said
        .slice(-said)
        .map((s) => `<p class="said">${esc(s)}</p>`)
        .join('') +
      `<p class="prompt">${esc(decision.prompt)}</p>` +
      `<div class="acts"><span class="btn">Review the plan</span><span class="btn ghost">Ask for changes</span></div></div>`
    );
  }
  const waits =
    sessionState === 'later'
      ? `<div class="waits-bar"><span class="eyebrow needs">${esc(decision.wait)}</span>` +
        `<span class="clip">${esc(decision.later)}</span><span class="spacer"></span>` +
        `<span class="act" data-session="asks">${glyph('doc')}Review</span></div>`
      : '';
  return (
    `${waits}<div class="composer"><div class="field">Say something to the agent…</div>` +
    `<div class="acts"><span class="tool-btn">${glyph('attach')}</span><span class="tool-btn">${glyph('mic')}</span>` +
    `<span class="spacer"></span><span class="tool-btn round">${glyph('send')}</span></div></div>`
  );
}

export function transcriptRow(row) {
  return {
    user: () => `<div class="said-user">${rich(row.text)}</div>`,
    high: () => `<p class="prose-high">${rich(row.text)}</p>`,
    low: () => `<p class="prose-low">${rich(row.text)}</p>`,
    tool: () =>
      `<div class="tool">${glyph('terminal', 14)}<span class="cmd">${esc(row.cmd)}</span>` +
      (row.failed ? `<span class="tool-result">${esc(row.result)}</span>` : '') +
      `</div>`,
    code: () =>
      `<pre class="code"><span class="f">${esc(row.file)}</span>${row.lines
        .map(([cls, text]) => {
          const marked = codeLine(text);
          return cls ? `<span class="${cls}">${marked}</span>\n` : `${marked}\n`;
        })
        .join('')}</pre>`,
    diff: () =>
      `<pre class="code"><span class="f">${esc(row.file)}</span>${row.lines
        .map(([cls, text]) => (cls ? `<span class="${cls}">${esc(text)}</span>` : `${esc(text)}\n`))
        .join('')}</pre>`,
    doc: () =>
      `<div class="ref-card">${glyph('doc')}<b>${esc(row.name)}</b><span class="ref-meta">${esc(row.meta)}</span></div>`,
    link: () => taskRefCard(row.id, row.title),
    note: () => `<div class="note">${esc(row.text)}</div>`,
  }[row.kind]();
}

/** The tools of a task at its stage: one lead tool, then the tools beside it, then the menu. */
export function toolsFor(t, w) {
  const open = ['session', 'Open the session'];
  const stop = ['stop', 'Stop'];
  const changes = ['changes', 'Changes'];
  const pr = w?.pr ? ['external', `PR ${w.pr[0]}`] : null;
  const edit = ['edit', 'Edit'];
  if (t.state === 'attention') {
    return { lead: ['doc', 'Review'], side: [open], menu: ['Answer later', 'Stop the agent'] };
  }
  if (t.state === 'unanswered') {
    return { reply: true, side: [open, stop], menu: ['Changes', 'Edit the task'] };
  }
  if (t.free) return { lead: open, side: [stop, ['plus', 'Make a task']], menu: [] };
  if (t.state === 'working') {
    return {
      lead: open,
      side: [stop, t.zone === 'built' ? pr : changes],
      menu: ['Edit the task', 'Open the dev env'],
    };
  }
  if (t.state === 'stopped') {
    return {
      lead: ['play', 'Resume'],
      side: [open, t.zone === 'built' ? pr : changes],
      menu: ['Edit the task', 'Cancel the task'],
    };
  }
  if (t.state === 'built') {
    return t.trouble
      ? {
          lead: ['play', t.trouble === 'Conflict' ? 'Resolve the conflict' : 'Fix the failure'],
          side: [pr],
          menu: ['Changes', 'Open the dev env', 'Reopen the task'],
        }
      : {
          lead: ['merge', 'Merge'],
          side: [changes, pr],
          menu: ['Open the dev env', 'Reopen the task'],
        };
  }
  if (t.state === 'done') {
    return {
      lead: w ? ['close', 'Close the worktree'] : null,
      side: [pr, ['branch', 'Reopen the branch']],
      menu: [],
    };
  }
  return t.zone === 'next'
    ? { lead: ['play', 'Start'], side: [edit], menu: ['Move to Queued', 'Duplicate', 'Cancel'] }
    : { lead: edit, side: [['play', 'Start now']], menu: ['Move to Next', 'Duplicate', 'Cancel'] };
}
