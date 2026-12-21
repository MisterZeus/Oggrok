// Oggrok entry point: file list, selection state, and wiring between views.

import { findDeepestAt, countIssues } from './node.js';
import { escapeHtml, fmtInt } from './bytes.js';
import { abbrHtml } from './abbr.js';
import { HexView } from './ui/hexview.js';
import { TreeView } from './ui/tree.js';
import { renderDetails, renderIssues } from './ui/details.js';
import { isReload, rememberFile, recallFile, forgetFile } from './persist.js';
import { formatTime } from './search.js';
import { PlayerSync } from './ui/player.js';
import { SearchBar } from './ui/search.js';
import { initSplitters } from './ui/splitters.js';
import { initAbbrTips } from './ui/abbr-tips.js';

const SNIFF_BYTES = 64 * 1024;
// Files above this are parsed in slices of about 200 ms, with a progress bar, so the page stays responsive (D58).
// Smaller files parse in one go, in well under a second.
const SLICED_PARSE_BYTES = 50 * 1024 * 1024;
const PARSE_SLICE_MS = 200;

const $ = id => document.getElementById(id);

const state = {
  files: [],        // [{id, file, status: 'checking'|'ready'|'rejected'|'error', reason}]
  current: null,    // entry being shown
  result: null,     // parseOgg result for `current`
  timeline: null,   // buildTimeline(result)
  summary: null,    // summarize(result, timeline)
  selected: null,
};
let nextId = 0;
let openToken = 0;

// ---------------------------------------------------------------- lazy parser (D47)

/**
 * The parser, codecs, timeline and summaries (engine.js) are not in the static import
 * graph, so the page is usable before they arrive. They are fetched when the browser is
 * idle after the page has loaded, or at once when a file needs them, whichever is first.
 */
let engine = null;
let enginePromise = null;
const LOADING_ENGINE = 'Loading the parser…';

function loadEngine() {
  enginePromise ??= import('./engine.js').then(
    m => (engine = m),
    err => { enginePromise = null; throw err; },   // let the next file try again
  );
  return enginePromise;
}

/** The engine, loading it now if needed and showing that in the busy indicator meanwhile. */
async function needEngine() {
  if (engine) return engine;
  setBusy(LOADING_ENGINE);
  try {
    return await loadEngine();
  } finally {
    if ($('busy').textContent === LOADING_ENGINE) setBusy('');
  }
}

function prefetchEngine() {
  const idle = window.requestIdleCallback ?? (cb => setTimeout(cb, 200));
  idle(() => loadEngine().catch(err => console.warn('Could not prefetch the parser:', err)));
}

initSplitters(document.querySelector('.layout'));
// Touch screens have no hover, so tapping an <abbr> shows its expansion (D59).
initAbbrTips({ focusable: 'h1 abbr' });

const hex = new HexView($('hex'), {
  widthSelect: $('hexWidth'),
  status: $('hexStatus'),
  onSelectOffset: offset => selectAt(offset, 1, 'hex'),
});
const tree = new TreeView($('tree'), { onSelect: node => select(node, 'tree') });
$('treeCollapse').addEventListener('click', () => {
  if (!state.selected) return;
  tree.collapseInside(state.selected);
  $('tree').focus();
});
$('treeExpand').addEventListener('click', () => {
  if (!state.selected) return;
  tree.expandInside(state.selected);
  $('tree').focus();
});

// Severity filter: "All" clears it; each severity button toggles on its own.
const filterButtons = [...document.querySelectorAll('.tree-filter [data-sev]')];
function applyFilter() {
  const sevs = filterButtons.filter(b => b.getAttribute('aria-pressed') === 'true').map(b => b.dataset.sev);
  $('filterAll').setAttribute('aria-pressed', String(!sevs.length));
  tree.setFilter(sevs);
}
$('filterAll').addEventListener('click', () => {
  for (const b of filterButtons) b.setAttribute('aria-pressed', 'false');
  applyFilter();
});
for (const b of filterButtons) b.addEventListener('click', () => {
  b.setAttribute('aria-pressed', String(b.getAttribute('aria-pressed') !== 'true'));
  applyFilter();
});

const FILTER_NAMES = { error: 'Errors', warning: 'Warnings', info: 'Info messages' };

/** Shows the file's issue counts on the filter buttons; a severity with none is disabled and cleared. */
function updateFilterCounts(issues) {
  const counts = countIssues(issues);
  for (const b of filterButtons) {
    const n = counts[b.dataset.sev];
    b.textContent = String(n);
    b.setAttribute('aria-label', `${FILTER_NAMES[b.dataset.sev]}: ${n}`);   // not just "3" (D53)
    b.disabled = n === 0;
    if (!n) b.setAttribute('aria-pressed', 'false');
  }
  applyFilter();
}

// ---------------------------------------------------------------- audio sync (D37)

const player = new PlayerSync({
  audio: $('player'),
  status: $('playPos'),
  errorBox: $('playError'),
  seekBox: $('seekOnClick'),
  followBox: $('followPlayback'),
  onPlaying: page => {
    tree.setPlaying(page ? page.offset : -1);
    hex.setPlaying(page ? [page.offset, page.length] : null);
  },
  onFollow: page => selectAt(page.offset, page.length, 'play'),
  pageAtTime: (tl, t) => engine.pageAtTime(tl, t),
});

/** The page or packet record behind a node or its nearest ancestor that has one. */
function recordOf(node) {
  for (let n = node; n; n = n.parent) {
    if (n.packet) return { packet: n.packet };
    if (n.page) return { page: n.page };
  }
  return null;
}

/** Playback time of a node (its packet's or page's start), or NaN. */
function nodeTime(node) {
  const rec = node && state.timeline ? recordOf(node) : null;
  if (!rec) return NaN;
  return rec.packet ? engine.packetTime(state.result, state.timeline, rec.packet) : engine.pageTime(state.timeline, rec.page);
}

// ---------------------------------------------------------------- search and go-to (D38)

const search = new SearchBar({
  form: $('search'), mode: $('searchMode'), input: $('searchInput'), ignoreCase: $('searchIgnoreCase'),
  prev: $('searchPrev'), status: $('searchStatus'),
}, {
  result: () => state.result,
  timeline: () => state.timeline,
  cursor: () => (state.selected && state.selected.ranges.length ? state.selected.ranges[0][0] : 0),
  showOffset: offset => { selectAt(offset, 1, 'search'); hex.setMatch([offset, 1]); hex.reveal(offset); },
  showMatch: (offset, length) => { selectAt(offset, length, 'search'); hex.setMatch([offset, length]); hex.reveal(offset); },
  showPage: (page, t, seek) => {
    selectAt(page.offset, page.length, 'search');
    hex.setMatch(null);
    if (seek) player.seek(t);
  },
  pageAtTime: (tl, t) => engine.pageAtTime(tl, t),
  pagesAtGranule: (result, g) => engine.pagesAtGranule(result, g),
});

window.addEventListener('keydown', e => {
  if (!state.result) return;
  const mod = e.ctrlKey || e.metaKey;
  if (mod && !e.altKey && (e.key === 'f' || e.key === 'F')) { e.preventDefault(); search.focus(); }
  else if (mod && !e.altKey && (e.key === 'g' || e.key === 'G')) { e.preventDefault(); search.focus('offset'); }
  else if (e.key === 'F3') { e.preventDefault(); search.run(e.shiftKey); }
});

// ---------------------------------------------------------------- files

/**
 * D39: browsers do not expose a file's path, so name, size and modification
 * time stand in for its identity.
 */
function sameFile(a, b) {
  return a.name === b.name && a.size === b.size && a.lastModified === b.lastModified;
}

/** Adds files not already in the list. A re-added file is opened instead, if it is ready. */
function addFiles(fileList) {
  const added = [];
  let existing = null;
  for (const file of fileList) {
    const known = state.files.find(e => sameFile(e.file, file)) || added.find(e => sameFile(e.file, file));
    if (known) { existing = known; continue; }
    added.push({ id: nextId++, file, status: 'checking', reason: '' });
  }
  if (added.length) {
    state.files.push(...added);
    renderFileList();
    for (const entry of added) checkFile(entry);
  } else if (existing && existing !== state.current) {
    openFile(existing);
  }
}

/** D16: accept by content, reading only the start of the file. */
async function checkFile(entry) {
  let sniff;
  try {
    ({ sniff } = await needEngine());
  } catch (err) {
    console.error(err);
    entry.status = 'error';
    entry.reason = `Could not load the parser: ${err.message}`;
    renderFileList();
    return;
  }
  try {
    const head = new Uint8Array(await entry.file.slice(0, SNIFF_BYTES).arrayBuffer());
    const verdict = sniff(head);
    entry.status = verdict.accepted ? 'ready' : 'rejected';
    entry.reason = verdict.accepted ? verdict.codecs.join(', ') : verdict.reason;
  } catch (err) {
    entry.status = 'error';
    entry.reason = `Could not read the file: ${err.message}`;
  }
  renderFileList();
  if (entry.status === 'ready' && !state.current) openFile(entry);
}

async function openFile(entry) {
  if (entry.status !== 'ready') return;
  const token = ++openToken;
  state.current = entry;
  renderFileList();
  showProgress(null);   // a cancelled parse of another file leaves its bar behind
  setBusy(`Reading ${entry.file.name}…`);
  try {
    const bytes = new Uint8Array(await entry.file.arrayBuffer());
    if (token !== openToken) return;
    setBusy(`Parsing ${fmtInt(bytes.length)} bytes…`);
    await new Promise(r => setTimeout(r, 0));   // let the status paint before the parse starts
    const t0 = performance.now();
    let result;
    if (bytes.length > SLICED_PARSE_BYTES) {
      showProgress(0);
      // Opening another file meanwhile cancels this parse (it resolves to null).
      result = await engine.parseOggAsync(bytes, entry.file.name, {
        sliceMs: PARSE_SLICE_MS,
        onProgress: fraction => { if (token === openToken) showProgress(fraction); },
        isCancelled: () => token !== openToken,
      });
    } else {
      result = engine.parseOgg(bytes, entry.file.name);
    }
    if (token !== openToken || !result) return;
    state.result = result;
    state.timeline = engine.buildTimeline(result);
    state.summary = engine.summarize(result, state.timeline);
    entry.parseMs = performance.now() - t0;
    showResult(entry, result);
    rememberFile(entry.file).then(kept => { if (token === openToken) $('keptNote').hidden = !kept; });
  } catch (err) {
    console.error(err);
    entry.status = 'error';
    entry.reason = `Parser failed: ${err.message}`;
    // The file is marked failed either way, but the shown result is cleared only if this is
    // still the file being opened: another may have been opened while this one was read.
    if (token !== openToken) { renderFileList(); return; }
    state.result = null;
    state.timeline = null;
    state.summary = null;
    renderFileList();
    showResult(null, null);
  } finally {
    if (token === openToken) { setBusy(''); showProgress(null); }
  }
}

/**
 * Each file is a button (D53), so it can be reached with Tab and opened with Enter or Space.
 * Files that cannot be opened stay focusable (aria-disabled) so their reason can be read.
 */
function renderFileList() {
  const ul = $('fileList');
  const focused = document.activeElement?.closest?.('#fileList [data-id]')?.dataset.id;
  if (!state.files.length) { ul.innerHTML = '<li class="muted">No files yet.</li>'; return; }
  ul.innerHTML = state.files.map(e => {
    const cls = [`st-${e.status}`, e === state.current ? 'current' : ''].join(' ');
    const note = e.status === 'checking' ? 'checking…' : e.reason;
    return `<li><button type="button" class="${cls}" data-id="${e.id}" title="${escapeHtml(note)}"`
      + `${e === state.current ? ' aria-current="true"' : ''}${e.status === 'ready' ? '' : ' aria-disabled="true"'}>`
      + `<span class="fname">${escapeHtml(e.file.name)}</span>`
      + `<span class="fmeta">${fmtInt(e.file.size)} B · ${abbrHtml(note)}</span></button></li>`;
  }).join('');
  if (focused !== undefined) ul.querySelector(`[data-id="${focused}"]`)?.focus();
}

$('fileList').addEventListener('click', e => {
  const li = e.target.closest('[data-id]');
  if (!li) return;
  const entry = state.files.find(f => f.id === Number(li.dataset.id));
  if (entry && entry !== state.current) openFile(entry);
});

// ---------------------------------------------------------------- views

function showResult(entry, result) {
  document.body.classList.toggle('has-file', !!result);
  $('keptNote').hidden = true;   // shown again once the new file is stored
  tree.setRoot(result ? result.root : null);
  updateFilterCounts(result ? result.issues : []);
  hex.setData(result);
  player.setFile(result, result ? state.timeline : null);
  search.forgetPosition();
  renderIssues($('issues'), $('issueCount'), result ? result.issues : [], i => selectAt(i.offset, i.length, 'issues'));
  showPlayer(entry);
  $('fileInfo').textContent = entry && result
    ? `${entry.file.name} · ${fmtInt(result.bytes.length)} bytes · ${fmtInt(result.pages.length)} pages · parsed in ${Math.round(entry.parseMs)} ms`
    : '';
  select(result ? result.root : null, 'load');
}

// One object URL at a time, for the file being shown: the previous one is revoked (D55).
let playerUrl = null;

function showPlayer(entry) {
  const audio = $('player');
  $('playerTools').hidden = !entry;
  const old = playerUrl;
  playerUrl = entry ? URL.createObjectURL(entry.file) : null;
  if (entry) { audio.src = playerUrl; audio.hidden = false; }
  else { audio.removeAttribute('src'); audio.load(); audio.hidden = true; }
  if (old) URL.revokeObjectURL(old);
}

/** source: 'tree' | 'hex' | 'issues' | 'load' | 'search' | 'play' */
function select(node, source) {
  state.selected = node;
  for (const id of ['treeCollapse', 'treeExpand']) $(id).setAttribute('aria-disabled', String(!node));
  if (node) tree.select(node, source !== 'tree');
  hex.setSelection(node, source !== 'hex' && source !== 'load');
  if (source !== 'search') { hex.setMatch(null); search.forgetPosition(); }

  const t = nodeTime(node);
  if ((source === 'tree' || source === 'hex') && player.seekOnClick && Number.isFinite(t)) player.seek(t);
  const rows = Number.isFinite(t) ? [['Plays at', `${formatTime(t)} <span class="muted">(${t.toFixed(3)} s)</span>`]] : [];
  renderDetails($('details'), node, state.result?.bytes, { rows, html: node ? engine.summaryHtml(node, state.summary) : '' });
}

function selectAt(offset, length, source) {
  if (!state.result) return;
  const node = findDeepestAt(state.result.root, offset, length);
  if (!node) return;
  select(node, source);
  if (source === 'issues') hex.reveal(offset);
}

// #busy is a status region: it stays in the page (empty when idle) so changes are announced.
function setBusy(text) {
  $('busy').textContent = text;
}

/** Shows the parse progress bar at `fraction` (0 to 1), or hides it for null. It is not a live region, so the
 * frequent updates are not announced; screen readers can still read its value. */
function showProgress(fraction) {
  const bar = $('parseProgress');
  bar.hidden = fraction === null;
  if (fraction !== null) bar.value = Math.round(fraction * 100);
}

// ---------------------------------------------------------------- input

// D54: the shown file is kept in IndexedDB for a reload; this removes it now.
$('forgetFile').addEventListener('click', () => {
  forgetFile();
  $('keptNote').hidden = true;
  $('openFiles').focus();   // the button that had focus is gone
});

// A real button (focusable, Enter and Space) opens the hidden file input.
$('openFiles').addEventListener('click', () => $('filePicker').click());
$('filePicker').addEventListener('change', e => {
  addFiles(e.target.files);
  e.target.value = '';   // allow picking the same file again
});

let dragDepth = 0;
window.addEventListener('dragenter', e => {
  if (![...e.dataTransfer.types].includes('Files')) return;
  dragDepth++;
  document.body.classList.add('dragging');
});
window.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) document.body.classList.remove('dragging');
});
window.addEventListener('dragover', e => e.preventDefault());
window.addEventListener('drop', e => {
  e.preventDefault();
  dragDepth = 0;
  document.body.classList.remove('dragging');
  addFiles(e.dataTransfer.files);
});

renderFileList();
showResult(null, null);

// D22: a reload reopens the file that was shown; any other visit starts empty.
if (isReload()) {
  recallFile().then(file => {
    if (file && !state.files.length) addFiles([file]);
  });
} else {
  forgetFile();
}

if (document.readyState === 'complete') prefetchEngine();
else window.addEventListener('load', prefetchEngine, { once: true });
