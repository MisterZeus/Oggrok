// Oggrok entry point: file list, selection state, and wiring between views.

import { parseOgg, sniff } from './ogg.js';
import { findDeepestAt, countIssues } from './node.js';
import { escapeHtml, fmtInt } from './bytes.js';
import { abbrHtml } from './abbr.js';
import { HexView } from './ui/hexview.js';
import { TreeView } from './ui/tree.js';
import { renderDetails, renderIssues } from './ui/details.js';
import { isReload, rememberFile, recallFile, forgetFile } from './persist.js';

const SNIFF_BYTES = 64 * 1024;

const $ = id => document.getElementById(id);

const state = {
  files: [],        // [{id, file, status: 'checking'|'ready'|'rejected'|'error', reason, url}]
  current: null,    // entry being shown
  result: null,     // parseOgg result for `current`
  selected: null,
};
let nextId = 0;
let openToken = 0;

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

/** Shows the file's issue counts on the filter buttons; a severity with none is disabled and cleared. */
function updateFilterCounts(issues) {
  const counts = countIssues(issues);
  for (const b of filterButtons) {
    const n = counts[b.dataset.sev];
    b.textContent = String(n);
    b.disabled = n === 0;
    if (!n) b.setAttribute('aria-pressed', 'false');
  }
  applyFilter();
}

// ---------------------------------------------------------------- files

function addFiles(fileList) {
  const added = [...fileList].map(file => ({ id: nextId++, file, status: 'checking', reason: '', url: null }));
  if (!added.length) return;
  state.files.push(...added);
  renderFileList();
  for (const entry of added) checkFile(entry);
}

/** D16: accept by content, reading only the start of the file. */
async function checkFile(entry) {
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
  setBusy(`Reading ${entry.file.name}…`);
  try {
    const bytes = new Uint8Array(await entry.file.arrayBuffer());
    if (token !== openToken) return;
    setBusy(`Parsing ${fmtInt(bytes.length)} bytes…`);
    await new Promise(r => setTimeout(r, 0));   // let the status paint before the (synchronous) parse
    const t0 = performance.now();
    const result = parseOgg(bytes, entry.file.name);
    if (token !== openToken) return;
    state.result = result;
    entry.parseMs = performance.now() - t0;
    showResult(entry, result);
    rememberFile(entry.file);
  } catch (err) {
    console.error(err);
    entry.status = 'error';
    entry.reason = `Parser failed: ${err.message}`;
    state.result = null;
    renderFileList();
    showResult(null, null);
  } finally {
    if (token === openToken) setBusy('');
  }
}

function renderFileList() {
  const ul = $('fileList');
  if (!state.files.length) { ul.innerHTML = '<li class="muted">No files yet.</li>'; return; }
  ul.innerHTML = state.files.map(e => {
    const cls = [`st-${e.status}`, e === state.current ? 'current' : ''].join(' ');
    const note = e.status === 'checking' ? 'checking…' : e.reason;
    return `<li class="${cls}" data-id="${e.id}" title="${escapeHtml(note)}">`
      + `<span class="fname">${escapeHtml(e.file.name)}</span>`
      + `<span class="fmeta">${fmtInt(e.file.size)} B · ${abbrHtml(note)}</span></li>`;
  }).join('');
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
  tree.setRoot(result ? result.root : null);
  updateFilterCounts(result ? result.issues : []);
  hex.setData(result);
  renderIssues($('issues'), $('issueCount'), result ? result.issues : [], i => selectAt(i.offset, i.length, 'issues'));
  showPlayer(entry);
  $('fileInfo').textContent = entry && result
    ? `${entry.file.name} · ${fmtInt(result.bytes.length)} bytes · ${fmtInt(result.pages.length)} pages · parsed in ${Math.round(entry.parseMs)} ms`
    : '';
  select(result ? result.root : null, 'load');
}

function showPlayer(entry) {
  const audio = $('player');
  if (!entry) { audio.removeAttribute('src'); audio.hidden = true; return; }
  if (!entry.url) entry.url = URL.createObjectURL(entry.file);
  audio.src = entry.url;
  audio.hidden = false;
}

/** source: 'tree' | 'hex' | 'issues' | 'load' */
function select(node, source) {
  state.selected = node;
  for (const id of ['treeCollapse', 'treeExpand']) $(id).setAttribute('aria-disabled', String(!node));
  if (node) tree.select(node, source !== 'tree');
  hex.setSelection(node, source !== 'hex' && source !== 'load');
  renderDetails($('details'), node, state.result?.bytes);
}

function selectAt(offset, length, source) {
  if (!state.result) return;
  const node = findDeepestAt(state.result.root, offset, length);
  if (!node) return;
  select(node, source);
  if (source === 'issues') hex.reveal(offset);
}

function setBusy(text) {
  $('busy').textContent = text;
  $('busy').hidden = !text;
}

// ---------------------------------------------------------------- input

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
