// Draws the desk mockup: the graph and the kanban from one data file, and the session panel
// beside them. The switches of the rig read the URL hash, so a URL names a state:
// desk.html#view=kanban&scheme=dark&session=asks&sel=dep9&zoom=fit&pop=tabs
import { zones, readings, session } from './desk-data.js';
import {
  esc,
  glyph,
  hashState,
  drawRig,
  buildModel,
  closeReason,
  worktreeChip,
  taskId,
  sessionHead,
  branchRef,
  prRef,
  commRef,
  trouble,
  stateWords,
  shape,
  icon,
  laneHead,
  nodeText,
  transcriptRow,
  sessionFoot,
  decisionBlock,
  stageTools,
  toolRow,
  toolMenu,
  nodeButton,
  toolLabel,
  taskBar,
  sampleNode,
  STAGES,
  STAGE_SAMPLES,
  worktreeByKey,
  isLive,
  byRank,
} from './kit.js';

const DEFAULTS = { view: 'graph', scheme: 'light', session: 'works', sel: '', zoom: '1', pop: '' };
const $ = (id) => document.getElementById(id);

const page = hashState(DEFAULTS);
const setState = page.set;
let state = page.read();
let drawnView = null;

const isSelected = (t) => t.id === state.sel || t.id === session.task;

// A view has one primary button: the first attention item has it, when no Decision is open.
let primaryId = null;
/** The first tool of a collapsed node, when the node waits on the user. */
const firstTool = (t) => {
  const button = nodeButton(t, worktreeByKey.get(t.worktree), t.id === primaryId);
  return button ? `<div class="node-acts">${button}</div>` : '';
};

// ---- The graph: one line for each project, packed in rows in each zone ----

const G = {
  col: 160,
  quietRow: 128,
  liveRow: 184,
  cols: { queued: 3, next: 2, running: 2, built: 2, done: 2 },
};

// This packing is older than the app's. `packLanes` in `src/canvas/lanes.ts` is the reference
// for the geometry of the graph.
function drawGraph(model) {
  const at = {};
  let x = 40;
  for (const zone of zones) {
    const cols = G.cols[zone.id];
    const width = cols * G.col + 100;
    const first = x + 40;
    at[zone.id] = { x, cols, width, first, turn: first + (cols - 1) * G.col + 152 };
    x += width;
  }
  at.queued.width += 40; // The first zone starts after the left margin of the canvas.
  const width = x + 40;
  const svg = [];
  const html = [];
  const mini = [];
  let top = 0;

  const stop = (t, sx, y) => {
    const live = isLive(t);
    svg.push(
      `<g class="hit" data-id="${esc(t.id)}" data-node transform="translate(${sx} ${y})">${shape(t, live ? 20 : 14, isSelected(t))}</g>`,
    );
    mini.push({ x: sx, y, t });
    const classes = ['stop', 'lab', live ? 'card' : 'quiet', `s-${t.state}`, `z-${t.zone}`];
    if (isSelected(t)) classes.push('sel');
    html.push(
      `<div class="${classes.join(' ')}" data-id="${esc(t.id)}" style="left:${sx - (live ? 16 : 10)}px;top:${y + (live ? 20 : 11)}px">${nodeText(t, true)}${firstTool(t)}</div>`,
    );
  };

  for (const lane of model.lanes) {
    const y0 = Math.ceil((top + 76) / 40) * 40;
    let d = `M52 ${y0}H${width - 40}`;
    let bottom = y0 + 62;

    for (const zone of zones) {
      const z = at[zone.id];
      const list = lane.tasks.filter((t) => t.zone === zone.id && !t.free);
      if (zone.id === 'running') list.sort(byRank);
      // Pack the stops in rows. The tasks of one worktree stay in one row when they fit.
      const rows = [[]];
      list.forEach((t, i) => {
        let run = 1;
        while (list[i + run] && t.worktree && list[i + run].worktree === t.worktree) run += 1;
        const startsGroup = i === 0 || list[i - 1].worktree !== t.worktree || !t.worktree;
        const row = rows.at(-1);
        if (row.length === z.cols || (startsGroup && run <= z.cols && row.length + run > z.cols)) {
          rows.push([]);
        }
        rows.at(-1).push(t);
      });
      if (!list.length) rows.pop();

      let y = y0;
      rows.forEach((row, r) => {
        const live = row.some(isLive);
        // The trunk row runs left to right. A branch row runs back from the turn.
        const xOf = (i) => z.first + (r === 0 ? i : z.cols - 1 - i) * G.col;
        row.forEach((t, i) => stop(t, xOf(i), y));
        // One worktree box round each run of stops of one worktree.
        for (let i = 0; i < row.length; i += 1) {
          const w = worktreeByKey.get(row[i].worktree);
          if (!w) continue;
          let end = i;
          while (row[end + 1]?.worktree === w.key) end += 1;
          const left = Math.min(xOf(i), xOf(end)) - 24;
          const boxWidth = Math.abs(xOf(end) - xOf(i)) + 152;
          const built = row.slice(i, end + 1).some((t) => t.zone === 'built');
          svg.unshift(
            `<rect class="worktree-box" x="${left}" y="${y - 32}" width="${boxWidth}" height="${live ? 174 : 104}" rx="8"/>`,
          );
          html.push(
            `<div class="wt-label lab" style="left:${left + 8}px;top:${y - 30}px;max-width:${boxWidth - 16}px">` +
              `<b>${w.host ? `<span class="host">${esc(w.host)}</span>` : ''}${esc(w.name)}</b>${built ? prRef(w) : ''}</div>`,
          );
          i = end;
        }
        if (r > 0) d += `M${z.turn + 40} ${y - 40}L${z.turn} ${y}H${xOf(row.length - 1)}`;
        bottom = Math.max(bottom, y + (live ? 142 : 72));
        if (r === rows.length - 1 && r > 0) {
          d += `M${z.turn} ${y0}L${z.turn + 40} ${y0 + 40}V${y - 40}`;
        }
        y += live ? G.liveRow : G.quietRow;
      });

      // A free agent is on no line: it sits below the rows of its zone.
      lane.tasks
        .filter((t) => t.zone === zone.id && t.free)
        .forEach((t, i) => {
          stop(t, z.first + i * G.col, y);
          bottom = Math.max(bottom, y + 142);
        });
    }

    svg.unshift(
      `<path class="lane${lane.dashed ? ' dashed' : ''}" style="stroke:${lane.colour}" d="${d}"/>`,
    );
    mini.push({ lane, d });
    html.push(
      `<div class="lane-head lab" style="left:40px;top:${y0 - 62}px">${laneHead(lane)}</div>`,
    );
    bottom += 14;
    if (lane.closable.length) {
      html.push(
        `<div class="close-row lab" style="left:56px;top:${bottom}px;width:${width - 120}px">` +
          `<span class="close-lead">Can close</span>${lane.closable
            .map((w) => `<span class="close-item">${worktreeChip(w)}${esc(closeReason(w))}</span>`)
            .join('')}</div>`,
      );
      bottom += 32;
    }
    top = bottom;
  }

  const height = top + 60;
  const rules = zones
    .slice(1)
    .map(
      (zone) =>
        `<line class="zone-rule" x1="${at[zone.id].x}" x2="${at[zone.id].x}" y2="${height}"/>`,
    )
    .join('');
  const heads = zones
    .map((zone) => {
      const n = model.onDesk.filter((t) => t.zone === zone.id).length;
      return `<span class="zone-col" style="width:${at[zone.id].width}px"><span class="zone-head">${zone.label}<b>${n}</b></span></span>`;
    })
    .join('');
  return {
    html:
      `<div class="world" style="width:${width}px">` +
      `<div class="zone-heads">${heads}</div>` +
      `<div class="plane" style="height:${height}px">` +
      `<svg width="${width}" height="${height}">${rules}${svg.join('')}</svg>${html.join('')}</div></div>`,
    mini: { width, height: height + 32, items: mini },
  };
}

// ---- Kanban ----

function kanbanCard(t) {
  const w = worktreeByKey.get(t.worktree);
  const live = isLive(t);
  const classes = ['kb-item', live ? 'card' : 'quiet', `s-${t.state}`, `z-${t.zone}`];
  if (isSelected(t)) classes.push('sel');
  if (live) {
    return (
      `<div class="${classes.join(' ')}" data-id="${esc(t.id)}">${icon(t, 16, isSelected(t))}` +
      `<div class="kb-text">${nodeText(t)}${firstTool(t)}</div></div>`
    );
  }
  // A quiet row has no room for the words of a flag: the icon is the flag.
  const flag = t.trouble
    ? `<span class="trouble" title="${esc(t.trouble)}">${glyph('warn', 13)}</span>`
    : '';
  const tail = t.zone === 'built' ? `${flag}${prRef(w)}` : '';
  return (
    `<div class="${classes.join(' ')}" data-id="${esc(t.id)}">${icon(t, 12, isSelected(t))}` +
    `<div class="kb-text"><div class="quiet-title">${esc(t.title)}</div>${commRef(t)}${firstTool(t)}</div>${tail}</div>`
  );
}

function drawKanban(model) {
  const heads = zones
    .map((zone) => {
      const n = model.onDesk.filter((t) => t.zone === zone.id).length;
      return `<span class="zone-head">${zone.label}<b>${n}</b></span>`;
    })
    .join('');
  const lanes = model.lanes
    .map((lane) => {
      const line = `<span class="kb-line${lane.dashed ? ' dashed' : ''}" style="--lane:${lane.colour}"></span>`;
      const head = `<div class="kb-lane-head">${laneHead(lane)}${line}</div>`;
      const cells = zones
        .map((zone) => {
          const list = lane.tasks.filter((t) => t.zone === zone.id).sort(byRank);
          // The Done zone folds to the three newest and a count.
          const shown = zone.id === 'done' ? list.slice(0, 3) : list;
          const more = list.length - shown.length;
          const close = zone.id === 'done' ? lane.closable.length : 0;
          return (
            `<div class="kb-cell">${shown.map(kanbanCard).join('')}` +
            (more > 0 ? `<div class="kb-more">${more} more done</div>` : '') +
            (close ? `<div class="kb-more">${close} can close</div>` : '') +
            `</div>`
          );
        })
        .join('');
      return `<div class="kb-lane">${head}<div class="kb-row">${cells}</div></div>`;
    })
    .join('');
  return { html: `<div class="kb"><div class="kb-heads">${heads}</div>${lanes}</div>` };
}

function popover(name, body) {
  return state.pop === name ? `<div class="popover pop-${name}">${body}</div>` : '';
}

function drawPanel(model) {
  const t = model.byId.get(session.task);
  const lane = model.lanes.find((l) => l.id === t.project);
  const w = worktreeByKey.get(t.worktree);
  const asks = state.session === 'asks';
  const later = state.session === 'later';
  const picker = Object.entries(session.more)
    .map(
      ([group, items]) =>
        `<div class="pop-group">${group}</div>${items.map((item) => `<div class="pop-item">${esc(item)}</div>`).join('')}`,
    )
    .join('');
  const foot = sessionFoot(state.session);
  // The Session tab is in view, so the Task bar leaves out "Open the session".
  $('panel').innerHTML =
    taskBar(t, w, lane.colour, {
      omit: 'open-session',
      menu: state.pop === 'more',
      variant: asks || later ? 'btn ghost' : 'btn ink',
    }) +
    `<div class="tabs">${session.tabs
      .map(
        (tab, i) =>
          `<span class="tab${i === 0 ? ' on' : ''}">${glyph(tab.icon, 14)}${esc(tab.label)}</span>`,
      )
      .join(
        '',
      )}<span class="tool-btn" data-pop="tabs">${glyph('plus')}</span>${popover('tabs', picker)}</div>` +
    sessionHead(t, !(asks || later)) +
    `<div class="transcript" id="transcript">${session.transcript.map(transcriptRow).join('')}</div>${foot}`;
  const transcript = $('transcript');
  transcript.scrollTop = transcript.scrollHeight;
}

// ---- The expanded card of a selected node ----

const hits = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

function drawExpanded(model, desk) {
  const t = model.byId.get(state.sel);
  const anchor = desk.querySelector(
    `[data-node][data-id="${CSS.escape(state.sel)}"], .kb-item[data-id="${CSS.escape(state.sel)}"]`,
  );
  if (!t || !anchor) return;
  const host = desk.querySelector('.plane, .kb');
  const w = worktreeByKey.get(t.worktree);
  const holder = document.createElement('div');
  // A view has one primary button. The Decision of the panel has it when the session asks.
  // The open session's node holds the same Decision, with its answer in Ink.
  const asks = state.session === 'asks';
  holder.innerHTML = expandedCard(t, w, {
    primary: !asks,
    decision: asks && t.id === session.task,
    before: model.byId.get(t.follows),
  });
  const el = holder.firstElementChild;
  host.append(el);

  // Place the card beside its node, where it covers no card of a node that waits.
  const origin = host.getBoundingClientRect();
  const zoom = origin.width / host.offsetWidth;
  const node = anchor.getBoundingClientRect();
  const size = el.getBoundingClientRect();
  const keep = [...desk.querySelectorAll('.card.s-attention, .card.s-unanswered')]
    .filter((label) => label.dataset.id !== state.sel)
    .map((label) => label.getBoundingClientRect());
  const spots = [
    [node.right + 16, node.top - 12],
    [node.left - size.width - 16, node.top - 12],
    [node.right + 16, node.bottom - size.height + 12],
    [node.left - size.width - 16, node.bottom - size.height + 12],
  ];
  const fits = ([left, top]) => {
    const box = { left, top, right: left + size.width, bottom: top + size.height };
    return (
      left >= origin.left + 8 && top >= origin.top + 8 && !keep.some((label) => hits(box, label))
    );
  };
  const [left, top] = spots.find(fits) ?? spots[0];
  el.style.left = `${(left - origin.left) / zoom}px`;
  el.style.top = `${(top - origin.top) / zoom}px`;
}

// ---- Zoom and pan: the graph is larger than any frame ----

function zoomOf(desk, world) {
  if (state.zoom !== 'fit') return Number(state.zoom) || 1;
  return Math.min(1, (desk.clientWidth - 2) / world.offsetWidth);
}

function drawMinimap(mini, desk, zoom) {
  const box = $('minimap');
  box.hidden = !mini;
  if (!mini) return;
  const scale = 150 / mini.width;
  const marks = mini.items
    .map((item) => {
      if (item.d) return `<path class="lane" style="stroke:${item.lane.colour}" d="${item.d}"/>`;
      const cls = item.t.state === 'attention' ? 'needs' : isLive(item.t) ? 'live' : '';
      return cls ? `<circle class="${cls}" cx="${item.x}" cy="${item.y}" r="30"/>` : '';
    })
    .join('');
  box.innerHTML = `<svg width="150" height="${mini.height * scale}" viewBox="0 0 ${mini.width} ${mini.height}">${marks}<rect class="frame" id="frame"/></svg>`;
  const frame = $('frame');
  const follow = () => {
    frame.setAttribute('x', desk.scrollLeft / zoom);
    frame.setAttribute('y', desk.scrollTop / zoom);
    frame.setAttribute('width', Math.min(desk.clientWidth / zoom, mini.width));
    frame.setAttribute('height', Math.min(desk.clientHeight / zoom, mini.height));
  };
  desk.onscroll = follow;
  follow();
}

// ---- The overlap count ----

/** Counts the pairs of labels, and of a label and a node, that cover each other. */
function countOverlaps(desk) {
  const boxes = [...desk.querySelectorAll('.lab, [data-node], .kb-item, .kb-more')]
    .map((el) => {
      const rect = el.getBoundingClientRect();
      const inset = el.matches('[data-node]') ? 2 : 0.5;
      return {
        el,
        left: rect.left + inset,
        right: rect.right - inset,
        top: rect.top + inset,
        bottom: rect.bottom - inset,
      };
    })
    .filter((box) => box.right > box.left);
  let count = 0;
  for (let i = 0; i < boxes.length; i += 1) {
    for (let j = i + 1; j < boxes.length; j += 1) {
      const [a, b] = [boxes[i], boxes[j]];
      if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
      if (a.el.matches('[data-node]') && b.el.matches('[data-node]')) continue;
      if (hits(a, b)) {
        count += 1;
        console.warn('overlap', a.el, b.el);
      }
    }
  }
  console.info(`desk mockup: view=${state.view} overlaps=${count}`);
  $('overlaps').textContent = count;
  document.body.dataset.overlaps = count;
}

// ---- The page ----

function drawChrome(model) {
  drawRig(state);
  const needs = model.onDesk.filter((t) => t.state === 'attention').length;
  $('attention-count').textContent = `${needs} ${needs === 1 ? 'needs' : 'need'} you`;
  $('attention-count').hidden = needs === 0;
  $('usage').innerHTML = `${glyph('gauge')}${readings.usage}`;
  $('usage').title = readings.detail;
  $('desk-tools').innerHTML =
    `<span class="segmented">${['graph', 'kanban', 'list']
      .map(
        (mode) =>
          `<span class="seg${state.view === mode ? ' on' : ''}" data-mode="${mode}" title="${mode}">${glyph(mode)}</span>`,
      )
      .join('')}</span>` +
    `<span class="act" data-pop="filter">${glyph('filter')}Filter</span>` +
    popover(
      'filter',
      `<div class="pop-group">Add a filter</div>${[
        'Project',
        'Branch',
        'Agent state',
        'Status',
        'Comm',
        'Host',
      ]
        .map((field) => `<div class="pop-item">${field}</div>`)
        .join('')}`,
    ) +
    `<span class="tool-btn">${glyph('search')}</span><span class="spacer"></span>` +
    (state.view === 'graph'
      ? `<span class="zoomer"><span class="tool-btn" data-zoom="out">${glyph('minus')}</span>` +
        `<span class="zoom-value" id="zoom-value"></span>` +
        `<span class="tool-btn" data-zoom="in">${glyph('plus')}</span>` +
        `<span class="tool-btn" data-zoom="fit" title="Fit">${glyph('fit')}</span></span>`
      : '');
}

function drawLegend() {
  const node = (zone, kind) => ({ zone, state: kind });
  const rows = [
    [node('queued', 'queued'), 'No agent yet'],
    [node('running', 'working'), 'An agent works'],
    [node('running', 'stopped'), 'The agent stopped'],
    [node('running', 'unanswered'), 'Waits on you: an unanswered agent'],
    [node('running', 'attention'), 'Waits on you: an attention item'],
    [node('built', 'built'), 'Built, no agent'],
    [node('built', 'working'), 'Built, an agent works on it'],
    [node('built', 'stopped'), 'Built, the agent stopped'],
    [node('done', 'done'), 'Done'],
  ];
  $('legend').innerHTML = rows
    .map(([t, text]) => `<span class="legend-item">${icon(t, isLive(t) ? 20 : 14)}${text}</span>`)
    .join('');
  $('key').innerHTML =
    `<span class="legend-item">${taskId('zcxi')} a task id</span>` +
    `<span class="legend-item">${worktreeChip({ name: 'golf' })} a worktree</span>` +
    `<span class="legend-item">${worktreeChip({ name: 'alpha', host: 'cobalt' })} a worktree on a remote host</span>` +
    `<span class="legend-item">${branchRef({ branch: 'feat/maelstrom-desk-mockup' })} a branch</span>` +
    `<span class="legend-item">${prRef({ pr: [666] })} a PR</span>` +
    `<span class="legend-item">${trouble({ trouble: 'Conflict' })} clean-up that a PR needs</span>` +
    `<span class="legend-item">${commRef({ comm: 'Skylift' })} a comm, by its codename</span>`;
  drawStages();
}

/** The sections below the app that show the Stage tools: the table, the node and the card. */
function drawStages() {
  $('tools').innerHTML = STAGES.map((stage) => {
    const { t } = STAGE_SAMPLES.find((s) => s.stage === stage.id);
    const first = stage.id === 'free' ? 'Open the session, or Resume' : toolLabel(stage.first);
    const why = stage.why ? ` <span class="soft">${esc(stage.why)}</span>` : '';
    const button =
      stage.button === false
        ? `–${why}`
        : `<b>${esc(toolLabel(stage.buttonTool ?? stage.first))}</b>${why}`;
    return (
      `<tr><td>${icon(t, isLive(t) ? 20 : 14)}${esc(stage.name)}</td><td>${esc(stage.when)}</td>` +
      `<td><b>${esc(first)}</b>${stage.id === 'built' ? ', split with auto-merge' : ''}</td>` +
      `<td>${esc(stage.beside.map((id) => toolLabel(id, true)).join(', ')) || '–'}</td><td>${button}</td></tr>`
    );
  }).join('');

  // The first attention item of the view has the one primary button.
  const firstAttention = STAGE_SAMPLES.find((s) => s.t.state === 'attention');
  $('node-stages').innerHTML = STAGE_SAMPLES.map(
    (s) =>
      `<div class="stage-cell"><span class="eyebrow">${esc(STAGES.find((stage) => stage.id === s.stage).name)}${s.t.exited ? ', the agent exited' : ''}</span>${sampleNode(s, s === firstAttention)}</div>`,
  ).join('');

  const card = (stageId, open = false) => {
    const s = STAGE_SAMPLES.find((x) => x.stage === stageId);
    return `<div class="stage-cell"><span class="eyebrow">${esc(STAGES.find((stage) => stage.id === stageId).name)}${open ? ', the menu open' : ''}</span>${expandedCard(s.t, s.w, { menu: open, decision: s.t.wait === 'Plan review' })}</div>`;
  };
  $('card-stages').innerHTML =
    ['next', 'works', 'attention-plan', 'built', 'done'].map((id) => card(id)).join('') +
    card('built', true);
}

/**
 * The Expanded node of a task: its title, its facts, its note and its Stage tools. With
 * `decision`, the Decision of the agent's wait takes the place of the note, and the first tool
 * is Ink.
 */
function expandedCard(
  t,
  w,
  { menu = false, primary = true, decision = false, before = null } = {},
) {
  const attention = t.state === 'attention';
  const tools = stageTools(t, w);
  const reply = tools.first?.id === 'reply';
  const variant = attention && primary && !decision ? 'btn' : 'btn ink';
  // The status of the task is a tag. The state of the agent is the node's mark and its words.
  const status = { queued: 'Todo', next: 'Todo', running: 'In progress', built: 'Built' };
  const tag = `<span class="tag">${t.free ? 'No task' : t.state === 'done' ? 'Merged' : status[t.zone]}</span>`;
  const agentWords = {
    working: `Agent works · ${t.phase}`,
    unanswered: `Agent unanswered · ${t.since}`,
    stopped: t.exited ? 'Agent exited' : 'Agent stopped',
  };
  const agent =
    `<span class="agent-state${attention ? ' needs' : ''}">${icon(t, 12)}` +
    `${esc(attention ? `Agent waits · ${t.wait}` : (agentWords[t.state] ?? 'No agent'))}</span>`;
  const prWords = { open: 'Ready to merge', 'ci-running': 'Checks run', merged: 'Merged' };
  const pr = w?.pr
    ? `${prRef(w)}<span>${t.trouble ? trouble(t) : esc(prWords[w.pr[1]] ?? '')}</span>`
    : trouble(t);
  const after =
    before && before.state !== 'done'
      ? `<div class="facts"><span>After</span>${taskId(before.id)}<span class="soft clip">${esc(before.title)}</span></div>`
      : '';
  const fixups = w?.fixups ? `<span>${w.fixups} ${w.fixups === 1 ? 'fixup' : 'fixups'}</span>` : '';
  return (
    `<div class="expanded${attention ? ' attention' : ''}">` +
    `<div class="x-head"><div class="heading">${esc(t.title)}</div>` +
    `<span class="tool-btn" data-close>${glyph('close')}</span></div>` +
    `<div class="facts status-line">${t.free ? '' : taskId(t.id)}${tag}${agent}${commRef(t)}</div>` +
    `<div class="x-where">` +
    (w ? `<div class="facts">${worktreeChip(w)}${branchRef(w)}</div>` : '') +
    (pr || fixups ? `<div class="facts">${pr}${fixups}</div>` : '') +
    after +
    `</div>` +
    (decision
      ? decisionBlock({ later: false, primary })
      : t.note
        ? `<p class="said">${esc(t.note)}</p>`
        : '') +
    (reply
      ? `<div class="reply"><span class="field">Reply to the agent…</span><span class="tool-btn round">${glyph('send')}</span></div>`
      : '') +
    `<div class="acts">${toolRow(reply ? { ...tools, first: null } : tools, { variant, menu: menu ? toolMenu(tools) : '' })}</div></div>`
  );
}

function render() {
  state = page.read();
  // A view that the page does not draw falls back to the graph.
  if (state.view !== 'kanban') state.view = 'graph';
  const model = buildModel(state.session);
  primaryId =
    state.session === 'asks' ? null : model.onDesk.find((t) => t.state === 'attention')?.id;
  const desk = $('desk');
  const keep = drawnView === state.view ? [desk.scrollLeft, desk.scrollTop] : null;
  drawChrome(model);
  drawPanel(model);
  desk.className = `desk-body view-${state.view}`;

  const drawn = state.view === 'kanban' ? drawKanban(model) : drawGraph(model);
  desk.innerHTML = drawn.html;
  const world = desk.querySelector('.world');
  const zoom = world ? zoomOf(desk, world) : 1;
  if (world) {
    world.style.zoom = zoom;
    $('zoom-value').textContent = `${Math.round(zoom * 100)}%`;
  }
  drawMinimap(drawn.mini, desk, zoom);
  countOverlaps(desk);
  if (state.sel) drawExpanded(model, desk);

  if (keep) {
    desk.scrollTo(...keep);
  } else if (world) {
    // Start with the open session's node in view.
    const find = (id) => desk.querySelector(`[data-id="${CSS.escape(id)}"]`);
    const node = find(state.sel || session.task) ?? find(session.task);
    const [box, frame] = [node.getBoundingClientRect(), desk.getBoundingClientRect()];
    desk.scrollTo(
      desk.scrollLeft + box.left - frame.left - frame.width * 0.55,
      desk.scrollTop + box.top - frame.top - frame.height * 0.3,
    );
  } else {
    desk.scrollTo(0, 0);
  }
  drawnView = state.view;
}

const ZOOMS = [0.35, 0.5, 0.65, 0.8, 1, 1.25];
let drag = null;
let dragged = false;

function onClick(event) {
  const option = event.target.closest('.rig-group a[data-value]');
  if (option) {
    event.preventDefault();
    setState({ sel: '', pop: '', [option.parentElement.dataset.key]: option.dataset.value });
    return;
  }
  const mode = event.target.closest('[data-mode]');
  if (mode) {
    if (mode.dataset.mode !== 'list') setState({ view: mode.dataset.mode, sel: '', pop: '' });
    return;
  }
  const pop = event.target.closest('[data-pop]');
  if (pop) {
    setState({ pop: state.pop === pop.dataset.pop ? '' : pop.dataset.pop });
    return;
  }
  const zoom = event.target.closest('[data-zoom]');
  if (zoom) {
    const now = Number($('zoom-value').textContent.replace('%', '')) / 100;
    const steps =
      zoom.dataset.zoom === 'in'
        ? ZOOMS.filter((z) => z > now + 0.01)
        : ZOOMS.filter((z) => z < now - 0.01).reverse();
    const fit = state.zoom === 'fit' ? '1' : 'fit';
    setState({ zoom: zoom.dataset.zoom === 'fit' ? fit : String(steps[0] ?? now) });
    return;
  }
  const answer = event.target.closest('[data-session]');
  if (answer) {
    setState({ session: answer.dataset.session });
    return;
  }
  if (event.target.closest('[data-close]')) {
    setState({ sel: '' });
    return;
  }
  const hit = event.target.closest('#desk [data-id]');
  if (hit && !dragged) {
    setState({ sel: hit.dataset.id === state.sel ? '' : hit.dataset.id, pop: '' });
    return;
  }
  if (state.pop) setState({ pop: '' });
}

document.addEventListener('click', onClick);

// Drag the canvas to pan it.
$('desk').addEventListener('pointerdown', (event) => {
  if (state.view !== 'graph' || event.button !== 0) return;
  const desk = $('desk');
  drag = { x: event.clientX, y: event.clientY, left: desk.scrollLeft, top: desk.scrollTop };
  dragged = false;
});
window.addEventListener('pointermove', (event) => {
  if (!drag) return;
  const [dx, dy] = [event.clientX - drag.x, event.clientY - drag.y];
  if (Math.abs(dx) + Math.abs(dy) > 4) dragged = true;
  $('desk').scrollTo(drag.left - dx, drag.top - dy);
});
window.addEventListener('pointerup', () => {
  drag = null;
});

window.addEventListener('hashchange', render);
window.addEventListener('resize', render);
drawLegend();
document.fonts.ready.then(render);
