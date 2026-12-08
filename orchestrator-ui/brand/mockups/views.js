// Draws the desktop views mockup: the task list, a plan, a changeset, the Task bar and the
// About box.
// The switches of the rig read the URL hash: views.html#view=changes&scheme=dark
import { readings, session } from './desk-data.js';
import { offDesk, OPEN_TASKS, openTask, plan, changes, about } from './views-data.js';
import {
  esc,
  glyph,
  hashState,
  drawRig,
  buildModel,
  worktreeChip,
  taskId,
  branchRef,
  prRef,
  commRef,
  trouble,
  stateWords,
  icon,
  codeLine,
  taskRefCard,
  taskBar,
  sessionHead,
  sessionFoot,
  transcriptRow,
  toolLabel,
  STAGES,
  STAGE_SAMPLES,
  worktreeByKey,
  waits,
  isLive,
} from './kit.js';

const page = hashState({ view: 'tasks', scheme: 'light', fb: 'empty' });
const $ = (id) => document.getElementById(id);
const model = buildModel('works');
const laneOf = (project) => model.lanes.find((lane) => lane.id === project);
const laneRef = (project) =>
  `<span class="lane-ref"><span class="lane-tick" style="background:${laneOf(project).colour}"></span>${esc(project)}</span>`;

/** Inline text of a document: `code`. */
const inline = (text) => esc(text).replace(/`(.+?)`/g, '<code>$1</code>');

/** The tool that opens a tab, by the tab's label. The Task bar leaves it out. */
const OPENS = { Session: 'open-session', Changes: 'changes', Plan: 'review-plan' };

/**
 * A tab names its task by the bare id: `id`, else the tab's own task. At full width, "Show the
 * desk" and Hide the panel end the strip.
 */
const tabStrip = (tabs, open, id = null) =>
  `<div class="tabs">${tabs
    .map(
      (tab) =>
        `<span class="tab${tab.label === open ? ' on' : ''}">${glyph(tab.icon, 14)}${taskId(id ?? tab.task)}${esc(tab.label)}</span>`,
    )
    .join('')}<span class="tool-btn">${glyph('plus')}</span><span class="spacer"></span>` +
  `<span class="act">${glyph('graph')}Show the desk</span>` +
  `<span class="tool-btn" title="Hide the panel">${glyph('chevron')}</span></div>`;

/** The Task bar and the tab strip of the panel, with one tab open. */
function panelHead(open) {
  const t = model.byId.get(session.task);
  const w = worktreeByKey.get(t.worktree);
  return (
    taskBar(t, w, laneOf(t.project).colour, { omit: OPENS[open] }) + tabStrip(session.tabs, open)
  );
}

// ---- The Task bar at five stages ----

const BAR_STAGES = [
  ['next', 'Task', [{ icon: 'doc', label: 'Task' }]],
  ['works', 'Session', session.tabs],
  ['attention-plan', 'Session', session.tabs],
  ['built', 'Changes', session.tabs],
  ['done', 'Session', session.tabs],
];

function drawBar() {
  const colour = laneOf('maelstrom').colour;
  const panels = BAR_STAGES.map(([stageId, open, tabs], i) => {
    const { t, w } = STAGE_SAMPLES.find((s) => s.stage === stageId);
    const stage = STAGES.find((s) => s.id === stageId);
    const left = OPENS[open];
    // The Decision of an open session has the primary button, so the bar's first tool is a ghost.
    const variant = t.state === 'attention' ? 'btn ghost' : 'btn ink';
    const note = left
      ? `The ${esc(open)} tab is in view, so the bar leaves out "${esc(toolLabel(left))}".`
      : 'No tool opens the tab in view.';
    const body =
      open === 'Session'
        ? sessionHead(t) +
          (i === 1
            ? `<div class="transcript">${session.transcript.slice(-3).map(transcriptRow).join('')}</div>${sessionFoot('works')}`
            : '')
        : '';
    return (
      `<div class="bar-case"><div class="facts"><span class="eyebrow">${esc(stage.name)}</span><span>${note}</span></div>` +
      `<section class="slot bar-panel">${taskBar(t, w, colour, { omit: left, variant, menu: stageId === 'built' })}` +
      `${tabStrip(tabs, open, t.id)}${body}</section></div>`
    );
  }).join('');
  return `<main class="bar-cases">${panels}</main>`;
}

// ---- The task list ----

const STATUS = { queued: 'Todo', next: 'Todo', running: 'In progress', built: 'Built' };
const ORDER = { attention: 0, unanswered: 1, working: 2, stopped: 3, built: 4 };

function quietState(t) {
  if (t.state === 'stopped') return 'Stopped';
  if (t.state === 'built') return 'Awaits a merge';
  if (t.zone === 'next') return 'Ready to start';
  return t.follows ? `After ${t.follows}` : '';
}

function taskRows() {
  const onDesk = model.onDesk
    .filter((t) => t.state !== 'done' && !t.free)
    .sort(
      (a, b) =>
        (ORDER[a.state] ?? (a.zone === 'next' ? 5 : 6)) -
        (ORDER[b.state] ?? (b.zone === 'next' ? 5 : 6)),
    )
    .map((t) => ({ ...t, desk: true, status: STATUS[t.zone] }));
  const known = new Set(onDesk.map((t) => t.id));
  const off = offDesk
    .filter(([, id]) => !known.has(id))
    .map(([project, id, title, , branch]) => ({
      project,
      id,
      title,
      branch,
      zone: 'queued',
      state: 'queued',
      status: 'Todo',
      desk: false,
    }));
  // The open task is in view, below the tasks that live.
  const quiet = onDesk.filter((t) => !isLive(t));
  const rest = [...quiet.slice(0, 9), ...off, ...quiet.slice(9)];
  return [
    ...onDesk.filter(isLive),
    ...rest.filter((t) => t.id === openTask.id),
    ...rest.filter((t) => t.id !== openTask.id),
  ];
}

/** The row that the mockup shows with the pointer on it: its node is a checkbox. */
const FOCUS_ROW = 4;

function taskRow(t, index) {
  const w = worktreeByKey.get(t.worktree);
  const open = t.id === openTask.id;
  const branch = open ? openTask.fields[0][1] : t.branch;
  const state = isLive(t) ? stateWords(t) : `<span>${esc(quietState(t))}</span>`;
  const status = `<span class="tag${t.state === 'attention' ? ' attention' : ''}">${t.state === 'attention' ? 'Needs you' : t.status}</span>`;
  const classes = [open ? 'open' : '', t.desk ? 'on-desk' : '', index === FOCUS_ROW ? 'focus' : ''];
  return (
    `<tr class="${classes.filter(Boolean).join(' ')}">` +
    `<td class="t-node">${icon(t, isLive(t) ? 16 : 12)}<span class="check"></span></td>` +
    `<td class="t-id">${taskId(t.id)}</td>` +
    `<td class="t-title"><div class="t-line"><span class="clip">${esc(t.title)}</span>${trouble(t)}${commRef(t)}</div></td>` +
    `<td>${laneRef(t.project)}</td>` +
    `<td class="t-branch">${w ? `${worktreeChip(w)}${t.zone === 'built' ? prRef(w) : ''}` : branch ? branchRef({ branch }) : ''}</td>` +
    `<td class="t-status">${status}${state}</td>` +
    `<td class="t-desk"><span class="toggle${t.desk ? ' on' : ''}" title="${t.desk ? 'On desk' : 'Off desk'}"></span></td>` +
    `</tr>`
  );
}

function drawTaskEditor() {
  const blocks = openTask.content
    .map(([kind, body]) => {
      if (kind === 'h') return `<h4>${esc(body)}</h4>`;
      if (kind === 'ul') return `<ul>${body.map((li) => `<li>${inline(li)}</li>`).join('')}</ul>`;
      return `<p>${inline(body)}</p>`;
    })
    .join('');
  const fields = openTask.fields
    .map(([label, value, kind]) => {
      const shown =
        kind === 'branch'
          ? branchRef({ branch: value })
          : kind === 'id'
            ? taskId(value)
            : esc(value);
      return `<dt>${esc(label)}</dt><dd>${shown}</dd>`;
    })
    .join('');
  return (
    `<section class="slot editor"><div class="ed-head"><div class="x-head">` +
    `<div class="heading">${esc(openTask.title)}</div><span class="tool-btn">${glyph('close')}</span></div>` +
    `<div class="facts">${taskId(openTask.id)}${laneRef(openTask.project)}<span class="tag">${openTask.status}</span>` +
    `<span class="soft pager"><span class="tool-btn">${glyph('back')}</span>12 of 42<span class="tool-btn">${glyph('chevron')}</span></span></div></div>` +
    `<div class="ed-body"><dl class="fields">${fields}</dl><div class="doc small-doc">${blocks}</div></div>` +
    `<div class="dock"><span class="act"><span class="toggle on"></span>On desk</span><span class="spacer"></span>` +
    `<span class="act">${glyph('edit')}Edit</span><span class="btn ink">${glyph('play')}Start</span></div></section>`
  );
}

function drawTasks() {
  const rows = taskRows();
  return (
    `<main class="split split-tasks"><section class="desk">` +
    `<div class="desk-tools tl-tools"><span class="search-field">${glyph('search', 14)}Search the tasks</span>` +
    `<span class="slider"><span class="on">Open</span><span>All</span></span>` +
    `<span class="act">${glyph('filter')}Filter</span>` +
    `<span class="spacer"></span><span class="soft-count">${OPEN_TASKS} open tasks</span></div>` +
    `<div class="desk-body tl-body"><table class="tl"><thead><tr>` +
    `<th></th><th>Id</th><th>Title</th><th>Project</th><th>Worktree or branch</th><th>Status</th><th>Desk</th></tr></thead>` +
    `<tbody>${rows.map(taskRow).join('')}</tbody></table></div></section>${drawTaskEditor()}</main>`
  );
}

// ---- A plan in review ----

function docBlock([kind, a, b]) {
  if (kind === 'h2') return `<h3>${esc(a)}</h3>`;
  if (kind === 'h3') return `<h4>${esc(a)}</h4>`;
  if (kind === 'p') return `<p>${inline(a)}</p>`;
  if (kind === 'ul') return `<ul>${a.map((li) => `<li>${inline(li)}</li>`).join('')}</ul>`;
  if (kind === 'quote') return `<blockquote>${inline(a)}</blockquote>`;
  if (kind === 'code') {
    return `<pre class="code"><span class="f">${esc(a)}</span>${b.map(esc).join('\n')}</pre>`;
  }
  return (
    `<table class="doc-table"><thead><tr>${a.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>` +
    b.map((row) => `<tr>${row.map((cell) => `<td>${inline(cell)}</td>`).join('')}</tr>`).join('') +
    `</tbody></table>`
  );
}

/** The review dock: the field and the verdict, or folded to one row by Answer later. */
function reviewDock(fb) {
  if (fb === 'later') {
    return (
      `<div class="dock"><span class="dock-note"><span class="eyebrow needs">Plan review</span>` +
      `Version ${plan.version} waits for your answer.</span><span class="spacer"></span>` +
      `<span class="act">${glyph('doc', 14)}Review</span></div>`
    );
  }
  const written = fb === 'written';
  return (
    `<div class="dock review-dock"><label class="review-field"><span class="dock-note"><span class="eyebrow needs">Plan review</span>` +
    `Version ${plan.version} · ${plan.status.toLowerCase()}</span>` +
    `<textarea id="feedback" rows="1" placeholder="A change or a question. Leave this empty to approve the plan.">${written ? esc(plan.feedback) : ''}</textarea></label>` +
    `<span class="act">${glyph('close')}Answer later</span>` +
    `<span class="btn" id="verdict">${written ? 'Ask for changes' : 'Approve'}</span></div>`
  );
}

function drawDoc(state) {
  const outline = plan.outline
    .map(
      ([name, depth, on]) =>
        `<span class="ol-item d${depth}${on ? ' on' : ''}">${esc(name)}</span>`,
    )
    .join('');
  const refs = plan.referencedBy.map(([id, title]) => taskRefCard(id, title)).join('');
  return (
    `<main class="full"><section class="slot reader">${panelHead('Plan')}` +
    `<div class="read-cols"><nav class="outline"><span class="eyebrow">In this plan</span>${outline}</nav>` +
    `<article class="doc" id="doc"><h2 class="title">${esc(plan.title)}</h2>` +
    `<div class="meta">${plan.kind} · ${taskId(plan.task)} · <span class="picker" title="${esc(plan.versions.join('\n'))}">version ${plan.version}${glyph('down', 12)}</span> · ${esc(plan.status.toLowerCase())} · ${esc(plan.read)}</div>` +
    plan.blocks.map(docBlock).join('') +
    `<h3>Referenced by</h3><div class="refs">${refs}</div></article></div>` +
    `${reviewDock(state.fb)}</section></main>`
  );
}

// ---- A changeset ----

function diffRow([kind, a, b, text, flag]) {
  if (kind === 'gap') return `<div class="gap">${glyph('more', 14)}${esc(a)}</div>`;
  if (kind === 'hunk') return `<div class="hunk">${esc(a)}</div>`;
  const sign = kind === 'a' ? '+' : kind === 'd' ? '−' : '';
  return (
    `<div class="row ${kind}${flag ? ' picked' : ''}"><span class="ln">${a}</span><span class="ln">${b}</span>` +
    `<span class="sign">${sign}</span><span class="src">${codeLine(text ?? '')}</span></div>`
  );
}

function fileCard(card) {
  const counts = card.pinned
    ? `<span class="soft-count">Not in this diff</span>`
    : `<span class="plus">+${card.added}</span>${card.removed ? `<span class="minus">−${card.removed}</span>` : ''}`;
  const comment = card.comment
    ? `<div class="held"><span class="quoted">${glyph('comment', 13)}Comment on ${esc(card.comment.on)}</span>` +
      `<p>${esc(card.comment.text)}</p><div class="facts"><span>You · held</span><span class="spacer"></span>` +
      `<span class="act">${glyph('edit', 14)}Edit</span><span class="act">${glyph('close', 14)}Delete</span></div></div>`
    : '';
  const rows = card.rows.map(diffRow);
  if (card.comment) rows.splice(card.rows.findIndex((row) => row[4]) + 1, 0, comment);
  return (
    `<article class="file-card"><header class="file-head"><span class="letter s-${card.status}">${card.pinned ? glyph('pin', 14) : card.status}</span>` +
    `<span class="path clip">${esc(card.path)}</span>${counts}<span class="spacer"></span>` +
    `<span class="act">${glyph('doc', 14)}View</span>` +
    (card.pinned ? `<span class="tool-btn" title="Unpin">${glyph('close', 14)}</span>` : '') +
    `</header><div class="diff">${rows.join('')}</div></article>`
  );
}

function drawChanges() {
  const [files, added, removed] = changes.stats;
  const revs =
    `<div class="rev on"><b>All commits</b><span class="soft-count">${changes.commits.length}</span></div>` +
    changes.commits
      .map(
        ([sha, subject]) =>
          `<div class="rev"><span class="sha">${sha.slice(0, 7)}</span><span class="clip">${esc(subject)}</span></div>`,
      )
      .join('') +
    `<div class="rev"><span>Uncommitted</span><span class="soft-count">0</span></div>`;
  const tree = changes.groups
    .map(
      (group) =>
        `<div class="tree-group"><span>${esc(group.name)}</span><span class="soft-count">${group.files.length}</span></div>` +
        group.files
          .map(([status, path, plus, minus]) => {
            const shown = changes.cards.some((card) => card.path === path);
            return (
              `<div class="tree-file${shown ? ' shown' : ''}"><span class="letter s-${status}">${status}</span>` +
              `<span class="clip">${esc(path.split('/').at(-1))}</span><span class="spacer"></span>` +
              `<span class="plus">+${plus}</span>${minus ? `<span class="minus">−${minus}</span>` : ''}</div>`
            );
          })
          .join(''),
    )
    .join('');
  // The file list: each changed file, in its group's order, before the file cards.
  const fileList = changes.groups
    .flatMap((group) => group.files)
    .map(
      ([status, path, plus, minus]) =>
        `<div class="list-file"><span class="letter s-${status}">${status}</span><span class="clip">${esc(path)}</span>` +
        `<span class="plus">+${plus}</span>${minus ? `<span class="minus">−${minus}</span>` : ''}</div>`,
    )
    .join('');
  const [first, second, pin] = changes.cards;
  return (
    `<main class="full"><section class="slot reader">${panelHead('Changes')}` +
    `<div class="chg-cols"><nav class="chg-rail"><span class="eyebrow">Changes to show</span>${revs}` +
    `<div class="tree-tools"><span class="segmented text"><span class="seg on">Changed</span><span class="seg">All</span></span>` +
    `<span class="spacer"></span><span class="tool-btn">${glyph('search', 14)}</span></div>${tree}` +
    `<div class="tree-group"><span>Pinned</span><span class="soft-count">1</span></div>` +
    `<div class="tree-file shown"><span class="letter">${glyph('pin', 12)}</span><span class="clip">layout.ts</span></div></nav>` +
    `<div class="chg-main"><div class="chg-head"><div class="heading">All commits</div>` +
    `<div class="facts">${branchRef(changes)}<span>${changes.commits.length} commits ahead of main</span>` +
    `<span><b>${files}</b> files</span><span class="plus">+${added}</span><span class="minus">−${removed}</span>` +
    `<span class="spacer"></span><span class="act"><span class="flip">${glyph('chevron', 14)}</span>Prev</span>` +
    `<span class="act">Next${glyph('chevron', 14)}</span>` +
    `<span class="act">${glyph('sync', 14)}Refresh</span></div></div>` +
    `<div class="file-list">${fileList}</div>` +
    `<div class="group-head">${glyph('down', 14)}<b>Brand</b><span class="soft-count">2 files</span><span class="plus">+6</span><span class="minus">−3</span></div>${fileCard(first)}` +
    `<div class="group-head">${glyph('down', 14)}<b>Mockups</b><span class="soft-count">4 files</span><span class="plus">+3271</span></div>${fileCard(second)}` +
    `<div class="group-head">${glyph('down', 14)}<b>Pinned</b><span class="soft-count">1 file</span></div>${fileCard(pin)}</div></div>` +
    `<div class="dock"><span class="dock-note">${glyph('comment', 14)}<b>1 comment</b> to the agent in ${worktreeChip({ name: 'golf' })}</span>` +
    `<span class="spacer"></span><span class="act">Clear</span><span class="btn ink">Post the comment</span></div></section></main>`
  );
}

// ---- The About box ----

function spark(values) {
  const step = 96 / (values.length - 1);
  const points = values.map((v, i) => `${(i * step).toFixed(1)},${(26 - v * 0.36).toFixed(1)}`);
  return `<svg class="spark" width="96" height="28" viewBox="0 0 96 28" aria-hidden="true"><polyline points="${points.join(' ')}"/></svg>`;
}

function drawAbout() {
  const facts = about.facts
    .map(
      ([label, value, kind]) =>
        `<dt>${esc(label)}</dt><dd${kind ? ` class="${kind}"` : ''}>${esc(value)}</dd>`,
    )
    .join('');
  const parts = about.parts
    .map(([name, hash]) => `<span class="part">${esc(name)} <b>${hash}</b></span>`)
    .join('');
  const hosts = about.hosts
    .map(
      (host) =>
        `<div class="host-row"><div class="host-name"><b>${esc(host.name)}</b><span>${esc(host.role)} · ${esc(host.state)}</span></div>` +
        `<span class="release">${esc(host.version)}</span>${spark(host.load)}<span class="soft-count">CPU ${host.load.at(-1)}%</span></div>`,
    )
    .join('');
  return (
    `${drawTasks()}<div class="scrim"></div>` +
    `<div class="about" role="dialog" aria-label="About maelstrom"><div class="about-head">` +
    `<svg class="mark" width="56" height="56" aria-hidden="true"><use href="../mark.svg#mark" /></svg>` +
    `<div><div class="wordmark about-name">maelstrom</div>` +
    `<p class="about-lede">Runs coding agents in parallel, each in its own worktree of a project.</p></div>` +
    `<span class="tool-btn">${glyph('close')}</span></div>` +
    `<div class="about-version"><span class="eyebrow">Version</span><div class="version-line"><b>${about.version}</b>` +
    `<span class="release">${about.release}</span><span class="spacer"></span>` +
    `<span class="act">${glyph('check', 14)}Up to date</span></div>` +
    `<div class="parts">${parts}</div>` +
    `<div class="facts"><span>${esc(about.update)}</span><span>The ${about.channel} channel</span></div></div>` +
    `<div class="about-block"><span class="eyebrow">Hosts</span>${hosts}</div>` +
    `<div class="about-block"><span class="eyebrow">Notifications</span>` +
    `<p class="about-note">Get a notification on this device when an item needs you.</p>` +
    `<span class="act"><span class="toggle on"></span>Push notifications</span></div>` +
    `<dl class="fields about-facts">${facts}</dl>` +
    `<div class="dock"><span class="act">${glyph('external', 14)}Documentation</span><span class="act">Sign out</span>` +
    `<span class="spacer"></span><span class="btn ghost">Add a project</span><span class="btn ink">Check for an update</span></div></div>`
  );
}

// ---- The page ----

const VIEWS = {
  tasks: ['Tasks', drawTasks],
  doc: ['Desk', drawDoc],
  changes: ['Desk', drawChanges],
  bar: ['Desk', drawBar],
  about: ['Tasks', drawAbout],
};

function render() {
  const state = page.read();
  const [pane, draw] = VIEWS[state.view] ?? VIEWS.tasks;
  drawRig(state);
  const needs = model.onDesk.filter((t) => t.state === 'attention').length;
  const unanswered = model.onDesk.filter((t) => waits(t)).length - needs;
  $('attention-count').textContent = `${needs} ${needs === 1 ? 'needs' : 'need'} you`;
  $('attention-count').title = `${unanswered} unanswered agents`;
  $('usage').innerHTML = `${glyph('gauge')}${readings.usage}`;
  for (const item of $('panes').children) item.classList.toggle('on', item.textContent === pane);
  $('view').innerHTML = draw(state);
  $('view').className = `view view-${state.view}`;
}

document.addEventListener('click', (event) => {
  const option = event.target.closest('.rig-group a[data-value]');
  if (!option) return;
  event.preventDefault();
  page.set({ [option.parentElement.dataset.key]: option.dataset.value });
});
// The verdict follows the field: with no text the button approves, and with text it asks.
document.addEventListener('input', (event) => {
  if (event.target.id !== 'feedback') return;
  $('verdict').textContent = event.target.value.trim() ? 'Ask for changes' : 'Approve';
});
window.addEventListener('hashchange', render);
document.fonts.ready.then(render);
