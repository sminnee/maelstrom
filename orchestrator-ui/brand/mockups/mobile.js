// Draws the mobile mockup: four screens of a phone, from the data of the desk mockup.
// The switches of the rig read the URL hash: mobile.html#scheme=dark&session=works
import { zones, readings, session } from './desk-data.js';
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
  laneHead,
  nodeText,
  transcriptRow,
  sessionFoot,
  worktreeByKey,
  waits,
  isLive,
  byRank,
} from './kit.js';

const page = hashState({ scheme: 'light', session: 'asks' });
const $ = (id) => document.getElementById(id);

/** The frame of one screen: the top bar, the body, then the foot. */
function screen(id, top, body, foot) {
  $(id).innerHTML = `${top}<div class="m-body">${body}</div>${foot}`;
}

function topBar(model) {
  const needs = model.onDesk.filter((t) => t.state === 'attention').length;
  return (
    `<header class="m-top"><span class="wordmark"><svg class="mark" width="22" height="22" aria-hidden="true">` +
    `<use href="../mark.svg#mark-32" /></svg><span>maelstrom</span></span><span class="spacer"></span>` +
    `<span class="act">${glyph('gauge')}${readings.usage}</span>` +
    (needs
      ? `<span class="tag attention">${needs} ${needs === 1 ? 'needs' : 'need'} you</span>`
      : '') +
    `</header>`
  );
}

/** The four places of the app, and the button that makes new work. */
function navBar(open, model) {
  const count = model.onDesk.filter(waits).length;
  const items = [
    ['desk', 'graph', 'Desk'],
    ['needs', 'bell', 'Needs you'],
    ['tasks', 'list', 'Tasks'],
    ['more', 'more', 'More'],
  ];
  return `<nav class="m-nav">${items
    .map(
      ([id, name, label]) =>
        `<span class="m-nav-item${id === open ? ' on' : ''}">${glyph(name, 20)}` +
        `${id === 'needs' && count ? `<b class="m-count">${count}</b>` : ''}<span>${label}</span></span>`,
    )
    .join('')}<span class="m-new">${glyph('plus', 20)}</span></nav>`;
}

// ---- The list: one tab for each zone, and the tasks of the open zone below its project ----

const OPEN_ZONE = 'running';

/** The switch between the list by zone and the list with a line. */
const listTools = (open) =>
  `<div class="m-tools"><span class="segmented">${['list', 'graph']
    .map((mode) => `<span class="seg${mode === open ? ' on' : ''}">${glyph(mode)}</span>`)
    .join('')}</span>` +
  `<span class="act">${glyph('filter')}Filter</span><span class="spacer"></span>` +
  `<span class="tool-btn">${glyph('search')}</span></div>`;

function zoneItem(t) {
  const w = worktreeByKey.get(t.worktree);
  const words = isLive(t)
    ? stateWords(t)
    : `<span>${t.state === 'stopped' ? 'Stopped' : ''}</span>`;
  return (
    `<div class="m-item ${isLive(t) ? 'live' : 'quiet'} s-${t.state}">${icon(t, isLive(t) ? 20 : 14)}` +
    `<div class="m-item-text"><div class="m-item-title">${esc(t.title)}</div>` +
    `<div class="facts">${words}${w ? worktreeChip(w) : ''}${prRef(w)}${trouble(t)}${commRef(t)}</div></div></div>`
  );
}

function drawZones(model) {
  const tabs = zones
    .map((zone) => {
      const n = model.onDesk.filter((t) => t.zone === zone.id).length;
      return `<span class="tab${zone.id === OPEN_ZONE ? ' on' : ''}">${zone.label}<b>${n}</b></span>`;
    })
    .join('');
  const groups = model.lanes
    .map((lane) => {
      const list = lane.tasks.filter((t) => t.zone === OPEN_ZONE).sort(byRank);
      if (!list.length) return '';
      return (
        `<div class="m-sub">${laneHead(lane)}<span class="soft-count">${list.length}</span></div>` +
        list.map(zoneItem).join('')
      );
    })
    .join('');
  screen(
    'm-zones',
    topBar(model),
    `${listTools('list')}<div class="m-zone-tabs">${tabs}</div>${groups}`,
    navBar('desk', model),
  );
}

// ---- The mobile graph: each project is one line that runs down the screen ----

function listStop(t) {
  const live = isLive(t);
  const w = worktreeByKey.get(t.worktree);
  const tail = !live && t.zone === 'built' ? prRef(w) : '';
  return (
    `<div class="m-stop ${live ? 'live' : 'quiet'} z-${t.zone}">${icon(t, live ? 20 : 14)}` +
    `<div class="m-text${live ? ` card s-${t.state}` : ''}">${nodeText(t)}</div>${tail}</div>`
  );
}

function drawList(model) {
  const lanes = model.lanes
    .map((lane) => {
      const live = lane.tasks.filter(isLive).sort(byRank);
      const built = lane.tasks.filter((t) => t.zone === 'built' && !isLive(t));
      const rest = lane.tasks.filter((t) => !isLive(t) && t.zone !== 'built');
      const count = (zone, word) => {
        const n = rest.filter((t) => t.zone === zone).length;
        return n ? `${n} ${word}` : '';
      };
      // A stopped task in Running is not live: it counts with the queued tasks.
      const folded = [
        count('running', 'stopped'),
        count('next', 'next'),
        count('queued', 'queued'),
        count('done', 'done'),
      ].filter(Boolean);
      // The Built zone shows the tasks with clean-up, then folds the rest.
      const shown = built
        .filter((t) => t.trouble)
        .concat(built.filter((t) => !t.trouble))
        .slice(0, 3);
      const moreBuilt = built.length - shown.length;
      if (moreBuilt > 0) folded.unshift(`${moreBuilt} more built`);
      return (
        `<section class="m-lane${lane.dashed ? ' dashed' : ''}" style="--lane:${lane.colour}">` +
        `<div class="m-lane-head">${laneHead(lane)}</div>` +
        `<div class="m-stops">${live.map(listStop).join('')}${shown.map(listStop).join('')}` +
        (folded.length
          ? `<div class="m-fold">${esc(folded.join(' · '))}${glyph('chevron', 14)}</div>`
          : '') +
        `</div></section>`
      );
    })
    .join('');
  screen('m-list', topBar(model), listTools('graph') + lanes, navBar('desk', model));
}

// ---- Needs you: each thing that waits on the user, the oldest wait first ----

function needRow(t, model, first) {
  const lane = model.lanes.find((l) => l.id === t.project);
  const w = worktreeByKey.get(t.worktree);
  const attention = t.state === 'attention';
  // A view has one primary button: the first attention item has it.
  const tool = attention
    ? `<div class="acts"><span class="btn${first ? '' : ' ghost'}">${glyph('doc')}Review</span>` +
      `<span class="act">${glyph('session')}Session</span></div>`
    : // The app's inline composer: the field, then attach and send under it.
      `<div class="composer inline"><div class="field">Reply to the agent…</div>` +
      `<div class="acts"><span class="tool-btn">${glyph('attach')}</span>` +
      `<span class="spacer"></span><span class="tool-btn round">${glyph('send')}</span></div></div>`;
  return (
    `<article class="m-need card s-${t.state}">` +
    `<div class="m-need-head">${icon(t, 20)}<div class="m-need-title"><div class="card-title">${esc(t.title)}</div>` +
    `<div class="facts"><span class="lane-tick" style="background:${lane.colour}"></span>` +
    `<span>${esc(lane.id)}</span>${w ? worktreeChip(w) : ''}${commRef(t)}</div></div></div>` +
    `<div class="facts">${stateWords(t)}${taskId(t.id)}</div>` +
    (t.note ? `<p class="said">${esc(t.note)}</p>` : '') +
    tool +
    `</article>`
  );
}

function drawNeeds(model) {
  const attention = model.onDesk.filter((t) => t.state === 'attention');
  const unanswered = model.onDesk.filter((t) => t.state === 'unanswered');
  const cleanUp = model.onDesk.filter((t) => t.trouble && !isLive(t));
  const group = (name, rows) => (rows ? `<div class="m-group eyebrow">${name}</div>${rows}` : '');
  const body =
    group('Attention items', attention.map((t, i) => needRow(t, model, i === 0)).join('')) +
    group('Unanswered agents', unanswered.map((t) => needRow(t, model, false)).join('')) +
    group(
      'Clean-up',
      cleanUp
        .map((t) => {
          const w = worktreeByKey.get(t.worktree);
          return (
            `<div class="m-row">${icon(t, 14)}<div class="m-row-text"><div class="quiet-title">${esc(t.title)}</div>` +
            `<div class="facts">${trouble(t)}${prRef(w)}${w ? worktreeChip(w) : ''}</div></div>` +
            `<span class="act">${glyph('play')}Fix</span></div>`
          );
        })
        .join(''),
    );
  screen(
    'm-needs',
    `<header class="m-top"><span class="title m-title">Needs you</span><span class="spacer"></span>` +
      `<span class="act">${glyph('gauge')}${readings.usage}</span></header>`,
    body,
    navBar('needs', model),
  );
}

// ---- The session of the open task ----

function drawSession(model, state) {
  const t = model.byId.get(session.task);
  const lane = model.lanes.find((l) => l.id === t.project);
  const w = worktreeByKey.get(t.worktree);
  const asks = state.session === 'asks';
  const later = state.session === 'later';
  const top =
    `<header class="m-top m-sess-top"><span class="tool-btn">${glyph('back', 20)}</span>` +
    `<div class="m-sess-title"><div class="clip"><b>${esc(t.title)}</b></div>` +
    `<div class="facts"><span class="lane-tick" style="background:${lane.colour}"></span>${worktreeChip(w)}${branchRef(w)}</div></div>` +
    `<span class="tool-btn">${glyph('more', 20)}</span></header>` +
    `<div class="tabs m-tabs">${[{ icon: 'list', label: 'Task' }, ...session.tabs]
      .map(
        (tab, i) =>
          `<span class="tab${i === 1 ? ' on' : ''}">${glyph(tab.icon, 14)}${esc(tab.label)}` +
          `${tab.label === 'Changes' ? '<b>4</b>' : ''}</span>`,
      )
      .join('')}<span class="spacer"></span><span class="tool-btn">${glyph('plus')}</span></div>`;
  const status =
    `<div class="m-status">${icon(t, 16, true)}<div class="facts">${taskId(t.id)}${stateWords(t)}` +
    `<span class="soft">${esc(session.model)} · ${esc(session.context)}</span></div>` +
    (asks || later ? '' : `<span class="act">${glyph('stop')}Stop</span>`) +
    `</div>`;
  const foot = sessionFoot(state.session, 1);
  $('m-session').innerHTML =
    `${top}${status}<div class="transcript" id="transcript">${session.transcript.map(transcriptRow).join('')}</div>${foot}`;
  const transcript = $('transcript');
  transcript.scrollTop = transcript.scrollHeight;
}

function render() {
  const state = page.read();
  const model = buildModel(state.session);
  drawRig(state);
  drawZones(model);
  drawList(model);
  drawNeeds(model);
  drawSession(model, state);
}

document.addEventListener('click', (event) => {
  const option = event.target.closest('.rig-group a[data-value]');
  const answer = event.target.closest('[data-session]');
  if (option) {
    event.preventDefault();
    page.set({ [option.parentElement.dataset.key]: option.dataset.value });
  } else if (answer) {
    page.set({ session: answer.dataset.session });
  }
});
window.addEventListener('hashchange', render);
document.fonts.ready.then(render);
