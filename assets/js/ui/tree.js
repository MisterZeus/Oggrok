// Virtualised, collapsible structure tree.

import { VirtualList } from './vlist.js';
import { childrenOf, hasChildren, ancestors, innerCounts, totalCount, nodeStart } from '../node.js';
import { nodeTextHtml } from '../abbr.js';

const ROW_HEIGHT = 22;
const INDENT = 14;
const EXPAND_LIMIT = 2000;
// Node types whose value is shown after the label.
const VALUE_TYPES = new Set(['field', 'lacing', 'toc', 'comment']);
const SEVERITIES = [['error', 'error'], ['warning', 'warning'], ['info', 'info message']];
const SEV_WORD = { error: 'error', warning: 'warning', info: 'info message' };

/** One circled count per severity for the issues inside a node (not its own issues). */
function badgesHtml(node) {
  if (totalCount(node.issueCounts) === node.issues.length) return '';
  const inner = innerCounts(node);
  let html = '';
  for (const [sev, word] of SEVERITIES) {
    const n = inner[sev];
    // The count alone means nothing to a screen reader: say what it counts (hidden text).
    if (n > 0) html += `<span class="badge badge-${sev}" title="${n} ${word}${n === 1 ? '' : 's'} inside"><span class="vh">, </span>${n}<span class="vh"> ${word}${n === 1 ? '' : 's'} inside</span></span>`;
  }
  return html;
}

export function worstSeverity(issues) {
  if (issues.some(i => i.severity === 'error')) return 'error';
  if (issues.some(i => i.severity === 'warning')) return 'warning';
  return issues.length ? 'info' : '';
}

export class TreeView {
  constructor(el, { onSelect }) {
    this.el = el;
    this.onSelect = onSelect;
    this.root = null;
    this.flat = [];          // [{node, depth}]
    this.selected = null;
    this.filter = new Set(); // severities to show; empty shows every node
    this.playingOffset = -1; // file offset of the page at the audio play position
    this.list = new VirtualList(el, {
      rowHeight: ROW_HEIGHT,
      renderRows: (a, b) => this.renderRows(a, b),
      // The indent is set through the CSSOM, not a style attribute, so the CSP needs no 'unsafe-inline' styles (D57).
      afterRender: rows => { for (const row of rows.children) row.style.paddingLeft = `${4 + Number(row.dataset.depth) * INDENT}px`; },
    });
    // ARIA tree: the container keeps focus and points at the selected row (D53).
    el.setAttribute('role', 'tree');
    el.setAttribute('aria-label', 'Structure');

    el.addEventListener('click', e => {
      const row = e.target.closest('[data-i]');
      if (!row) return;
      const { node } = this.flat[Number(row.dataset.i)];
      if (e.target.closest('.tw')) this.toggle(node);
      else this.onSelect(node);
    });
    el.addEventListener('dblclick', e => {
      const row = e.target.closest('[data-i]');
      if (row && !e.target.closest('.tw')) this.toggle(this.flat[Number(row.dataset.i)].node);
    });
    el.addEventListener('keydown', e => this.onKey(e));
  }

  setRoot(root) {
    this.root = root;
    this.selected = null;
    this.el.scrollTop = 0;
    this.rebuild();
  }

  /** Shows only nodes whose subtree has an issue of one of `severities` (all nodes when empty). */
  setFilter(severities) {
    this.filter = new Set(severities);
    this.afterBulkToggle();
  }

  /** True if `node` passes the severity filter. */
  passes(node) {
    if (!this.filter.size) return true;
    for (const sev of this.filter) if (node.issueCounts[sev] > 0) return true;
    return false;
  }

  /** Rebuilds the visible rows. The selected node and its ancestors are always kept. */
  rebuild() {
    this.flat = [];
    const keep = new Set(this.selected ? [...ancestors(this.selected), this.selected] : []);
    const walk = (node, depth) => {
      this.flat.push({ node, depth });
      if (node.expanded) {
        for (const c of childrenOf(node)) if (keep.has(c) || this.passes(c)) walk(c, depth + 1);
      }
    };
    if (this.root) walk(this.root, 0);
    this.list.setCount(this.flat.length);
  }

  indexOf(node) { return this.flat.findIndex(r => r.node === node); }

  /** Marks the row of the page starting at `offset` (-1 for none) as playing. */
  setPlaying(offset) {
    if (offset === this.playingOffset) return;
    this.playingOffset = offset;
    this.list.render();
  }

  toggle(node) {
    if (!hasChildren(node)) return;
    node.expanded = !node.expanded;
    this.rebuild();
  }

  /**
   * Collapses every expanded node strictly inside `node`, including ones hidden under
   * a collapsed parent; `node` itself stays as it is. Only children that are already
   * built are walked (an unbuilt lazy node cannot have expanded descendants).
   */
  collapseInside(node) {
    let changed = false;
    const walk = n => {
      for (const c of n.children) {
        walk(c);
        if (c.expanded) { c.expanded = false; changed = true; }
      }
    };
    walk(node);
    if (changed) this.afterBulkToggle();
  }

  /**
   * Expands `node` if it is collapsed; otherwise expands every collapsed node that is
   * currently visible inside it, i.e. one more level per call. At most EXPAND_LIMIT
   * nodes are expanded per call (in tree order), so a whole 100 MB file cannot be
   * expanded at once.
   */
  expandInside(node) {
    if (!hasChildren(node)) return;
    if (!node.expanded) { node.expanded = true; this.afterBulkToggle(); return; }
    const todo = [];
    const walk = n => {
      for (const c of childrenOf(n)) {
        if (todo.length >= EXPAND_LIMIT) return;
        if (c.expanded) walk(c);
        else if (hasChildren(c)) todo.push(c);
      }
    };
    walk(node);
    for (const c of todo) c.expanded = true;
    if (todo.length) this.afterBulkToggle();
  }

  afterBulkToggle() {
    this.rebuild();
    const i = this.selected ? this.indexOf(this.selected) : -1;
    if (i >= 0) this.list.scrollToRow(i, 'nearest');
  }

  /** Marks `node` selected; with reveal, expands its ancestors and scrolls it into view. */
  select(node, reveal) {
    this.selected = node;
    if (reveal) {
      let changed = false;
      for (const a of ancestors(node)) if (!a.expanded) { a.expanded = true; changed = true; }
      if (changed || this.indexOf(node) < 0) this.rebuild();
      const i = this.indexOf(node);
      if (i >= 0) this.list.scrollToRow(i, 'nearest');
    }
    this.list.render();
  }

  onKey(e) {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    if (!this.flat.length) return;
    // With nothing selected (or the selection filtered out), the first key picks the first row.
    const i = this.selected ? this.indexOf(this.selected) : -1;
    if (i < 0) {
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
      e.preventDefault();
      const t = e.key === 'End' ? this.flat.length - 1 : 0;
      this.onSelect(this.flat[t].node);
      this.list.scrollToRow(t, 'nearest');
      return;
    }
    const node = this.selected;
    const page = Math.max(1, Math.floor(this.list.visibleRows()) - 1);
    let target = null;
    switch (e.key) {
      case 'Home': target = this.flat[0].node; break;
      case 'End': target = this.flat.at(-1).node; break;
      case 'PageDown': target = this.flat[Math.min(this.flat.length - 1, i + page)].node; break;
      case 'PageUp': target = this.flat[Math.max(0, i - page)].node; break;
      case 'ArrowDown': target = this.flat[i + 1]?.node; break;
      case 'ArrowUp': target = this.flat[i - 1]?.node; break;
      case 'ArrowRight':
        if (hasChildren(node) && !node.expanded) { this.toggle(node); e.preventDefault(); return; }
        target = this.flat[i + 1]?.depth > this.flat[i].depth ? this.flat[i + 1].node : null;
        break;
      case 'ArrowLeft':
        if (node.expanded) { this.toggle(node); e.preventDefault(); return; }
        target = node.parent;
        break;
      case 'Enter': case ' ': this.toggle(node); e.preventDefault(); return;
      default: return;
    }
    e.preventDefault();
    if (!target) return;
    this.onSelect(target);
    const t = this.indexOf(target);
    if (t >= 0) this.list.scrollToRow(t, 'nearest');
  }

  renderRows(first, last) {
    let html = '';
    let active = '';
    for (let i = first; i < last; i++) {
      const { node, depth } = this.flat[i];
      const open = hasChildren(node) ? node.expanded : null;
      const twisty = open === null ? '' : open ? '▾' : '▸';
      const sev = worstSeverity(node.issues);
      const value = VALUE_TYPES.has(node.type)
        ? `<span class="val">${nodeTextHtml(node, node.display)}</span>` : '';
      const badge = badgesHtml(node);
      const playing = node.type === 'page' && nodeStart(node) === this.playingOffset;
      const selected = node === this.selected;
      if (selected) active = `trow-${i}`;
      // Position among the node's siblings, since only the visible rows are in the DOM.
      const siblings = node.parent ? childrenOf(node.parent) : [node];
      const aria = `role="treeitem" id="trow-${i}" aria-level="${depth + 1}" aria-setsize="${siblings.length}" aria-posinset="${siblings.indexOf(node) + 1}"`
        + ` aria-selected="${selected}"${open === null ? '' : ` aria-expanded="${open}"`}`;
      // Colour-only cues (issue colour, play bar) get hidden text too.
      const said = (sev ? ` (${SEV_WORD[sev]})` : '') + (playing ? ' (playing)' : '');
      html += `<div class="trow${selected ? ' selected' : ''}${playing ? ' playing' : ''}" ${aria} data-i="${i}" data-depth="${depth}"${playing ? ' title="Playing"' : ''}>`
        + `<span class="tw" aria-hidden="true">${twisty}</span><span class="lbl t-${node.type}${sev ? ' sev-' + sev : ''}">${nodeTextHtml(node, node.label)}</span>${value}`
        + `${said ? `<span class="vh">${said}</span>` : ''}${badge}</div>`;
    }
    if (active) this.el.setAttribute('aria-activedescendant', active);
    else this.el.removeAttribute('aria-activedescendant');
    return html;
  }
}
