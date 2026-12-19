// Details of the selected node, and the file's issue list.

import { escapeHtml, fmtOffset, fmtInt, hex2, hexN } from '../bytes.js';
import { nodeStart, nodeSize, innerCounts, totalCount, countIssues } from '../node.js';
import { abbrHtml, nodeTextHtml } from '../abbr.js';

const MAX_PREVIEW = 16;
const MAX_RANGES = 8;
const MAX_ISSUES = 2000;
const SEV_ICON = { error: '✖', warning: '▲', info: 'ℹ' };
const SEV_NAME = { error: 'Error', warning: 'Warning', info: 'Info' };
const SEV_RANK = { error: 0, warning: 1, info: 2 };

// Most severe first, then by file offset. Returns a sorted copy.
function sortIssues(issues) {
  return issues.slice().sort((a, b) =>
    (SEV_RANK[a.severity] ?? 3) - (SEV_RANK[b.severity] ?? 3) || a.offset - b.offset || a.length - b.length);
}

const plural = (n, word) => `${fmtInt(n)} ${word}${n === 1 ? '' : 's'}`;

/** "2 errors, 1 info message": the non-zero counts, or '' when all are zero. */
function countsText(c) {
  return [[c.error, 'error'], [c.warning, 'warning'], [c.info, 'info message']]
    .filter(([n]) => n > 0).map(([n, w]) => plural(n, w)).join(', ');
}

function issueHtml(i) {
  // The icon is hidden from screen readers, which read the severity as a word instead.
  return `<span class="sev sev-${i.severity}" title="${i.severity}" aria-hidden="true">${SEV_ICON[i.severity]}</span><span class="vh">${SEV_NAME[i.severity]}:</span> ${abbrHtml(i.message)}`
    + (i.spec ? ` <span class="spec">${abbrHtml(i.spec)}</span>` : '');
}

/**
 * Shows `node`. `extra.rows` ([label, html]) go after the standard rows, and
 * `extra.html` (e.g. the file summary) after the bit table.
 */
export function renderDetails(el, node, bytes, extra = {}) {
  if (!node) { el.innerHTML = '<p class="muted">Nothing selected.</p>'; return; }
  const rows = [];
  const size = nodeSize(node);
  if (node.ranges.length) {
    rows.push(['Offset', fmtOffset(nodeStart(node))]);
    rows.push(['Length', `${fmtInt(size)} byte${size === 1 ? '' : 's'}`]);
  }
  if (node.ranges.length > 1) {
    const shown = node.ranges.slice(0, MAX_RANGES).map(([o, l]) => `0x${hexN(o)} +${fmtInt(l)}`).join('<br>');
    const more = node.ranges.length > MAX_RANGES ? `<br>… ${node.ranges.length - MAX_RANGES} more` : '';
    rows.push(['Ranges', `${node.ranges.length} pieces<br>${shown}${more}`, true]);
  }
  if (node.display !== undefined) rows.push(['Value', nodeTextHtml(node, node.display), true]);
  if (size > 0 && size <= MAX_PREVIEW * 4) {
    const [o] = node.ranges[0];
    const n = Math.min(node.ranges[0][1], MAX_PREVIEW);
    let hex = '';
    for (let i = 0; i < n; i++) hex += hex2(bytes[o + i]) + ' ';
    rows.push(['Bytes', `<code>${hex.trim()}${size > n ? ' …' : ''}</code>`, true]);
  }
  for (const [k, v] of extra.rows ?? []) rows.push([k, v, true]);

  let html = `<h3>${nodeTextHtml(node, node.label)}</h3><p class="muted type">${escapeHtml(node.type)}</p>`;
  html += '<table class="kv">' + rows.map(([k, v, raw]) => `<tr><th>${k}</th><td>${raw ? v : escapeHtml(v)}</td></tr>`).join('') + '</table>';

  if (node.bits) {
    html += '<h4>Bits</h4><table class="bits"><tr><th>Bits</th><th>Field</th><th>Value</th><th>Meaning</th></tr>';
    for (const b of node.bits) {
      const width = b.msb - b.lsb + 1;
      const range = width === 1 ? `${b.msb}` : `${b.msb}–${b.lsb}`;
      html += `<tr><td>${range}</td><td>${abbrHtml(b.name)}</td><td><code>${b.value.toString(2).padStart(width, '0')}</code></td><td>${abbrHtml(b.meaning)}</td></tr>`;
    }
    html += '</table>';
  }
  html += extra.html ?? '';

  if (node.issues.length) {
    html += '<h4>Issues</h4><ul class="issue-list">' + sortIssues(node.issues).map(i => `<li>${issueHtml(i)}</li>`).join('') + '</ul>';
  }
  const inner = innerCounts(node);
  if (totalCount(inner) > 0) html += `<p class="muted">Inside this item: ${countsText(inner)}.</p>`;
  el.innerHTML = html;
}

/**
 * The file's issues as a listbox (D53): one tab stop, the arrow keys, Home and End move
 * between issues, and Enter, Space or a click goes to one.
 */
export function renderIssues(listEl, countEl, issues, onPick) {
  countEl.textContent = countsText(countIssues(issues));
  listEl.onclick = listEl.onkeydown = null;
  if (!issues.length) {
    listEl.setAttribute('role', 'list');
    listEl.removeAttribute('aria-label');
    listEl.innerHTML = '<li class="muted">No issues found.</li>';
    return;
  }
  const shown = sortIssues(issues).slice(0, MAX_ISSUES);
  listEl.setAttribute('role', 'listbox');
  listEl.setAttribute('aria-label', 'Issues');
  listEl.innerHTML = shown.map((i, k) => `<li role="option" id="issue-${k}" data-k="${k}" tabindex="${k ? -1 : 0}" aria-selected="false"><span class="at">0x${hexN(i.offset)}</span> ${issueHtml(i)}</li>`).join('')
    + (issues.length > MAX_ISSUES ? `<li role="option" aria-disabled="true" class="muted">… and ${fmtInt(issues.length - MAX_ISSUES)} more</li>` : '');
  const items = () => listEl.querySelectorAll('[data-k]');
  const focusItem = li => {
    for (const x of items()) x.tabIndex = -1;
    li.tabIndex = 0;
    li.focus();
  };
  const pick = li => {
    for (const x of listEl.querySelectorAll('[aria-selected="true"]')) x.setAttribute('aria-selected', 'false');
    li.setAttribute('aria-selected', 'true');
    focusItem(li);
    onPick(shown[Number(li.dataset.k)]);
  };
  listEl.onclick = e => {
    const li = e.target.closest('[data-k]');
    if (li) pick(li);
  };
  listEl.onkeydown = e => {
    const li = e.target.closest('[data-k]');
    if (!li || e.ctrlKey || e.altKey || e.metaKey) return;
    const all = items(), k = Number(li.dataset.k);
    const next = { ArrowDown: k + 1, ArrowUp: k - 1, Home: 0, End: all.length - 1 }[e.key];
    if (next !== undefined) {
      e.preventDefault();
      if (all[next]) focusItem(all[next]);
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      pick(li);
    }
  };
}
