// A virtualised list of fixed-height rows. Only the visible rows are in the DOM.
//
// Layout: the scroll container holds a sticky "layer" exactly one viewport tall,
// followed by a spacer that makes up the rest of the scroll height. Rows are drawn
// into the layer. Browsers cap element heights (Firefox at about 17.9M px), so when
// the list is taller than MAX_PX the scroll position is mapped proportionally onto
// rows instead of 1:1. That keeps 100 MB files (millions of hex rows) scrollable.

const MAX_PX = 8_000_000;

export class VirtualList {
  /**
   * @param {HTMLElement} el scroll container
   * @param {{rowHeight: number, renderRows: (first: number, last: number) => string, afterRender?: (rows: HTMLElement) => void}} opts
   */
  constructor(el, { rowHeight, renderRows, afterRender }) {
    this.el = el;
    this.rowHeight = rowHeight;
    this.renderRows = renderRows;
    this.afterRender = afterRender;
    this.count = 0;
    this.frame = 0;
    el.classList.add('vlist');
    this.layer = document.createElement('div');
    this.layer.className = 'vlist-layer';
    this.rows = document.createElement('div');
    this.rows.className = 'vlist-rows';
    this.layer.appendChild(this.rows);
    this.spacer = document.createElement('div');
    this.spacer.className = 'vlist-spacer';
    // The wrappers carry no meaning, so rows are direct children of `el` in the accessibility
    // tree (a role="tree" container must own its treeitems).
    for (const d of [this.layer, this.rows, this.spacer]) d.setAttribute('role', 'none');
    el.append(this.layer, this.spacer);
    el.addEventListener('scroll', () => this.schedule(), { passive: true });
    new ResizeObserver(() => { this.updateSpacer(); this.schedule(); }).observe(el);
  }

  setCount(n) {
    this.count = n;
    this.updateSpacer();
    this.render();
  }

  virtualHeight() { return Math.min(this.count * this.rowHeight, MAX_PX); }

  updateSpacer() {
    this.spacer.style.height = `${Math.max(0, this.virtualHeight() - this.el.clientHeight)}px`;
  }

  visibleRows() { return this.el.clientHeight / this.rowHeight; }

  maxRow() { return Math.max(0, this.count - this.visibleRows()); }

  maxScroll() { return Math.max(0, this.virtualHeight() - this.el.clientHeight); }

  /** The (fractional) row shown at the top of the viewport. */
  topRow() {
    const ms = this.maxScroll();
    return ms > 0 ? Math.min(this.maxRow(), (this.el.scrollTop / ms) * this.maxRow()) : 0;
  }

  /** Scrolls so `row` is visible. align 'top' puts it first; 'nearest' scrolls only if needed. */
  scrollToRow(row, align = 'nearest') {
    const top = this.topRow();
    const vis = Math.floor(this.visibleRows());
    let target;
    if (align === 'top') target = row;
    else if (align === 'center') target = row - vis / 2;
    else if (row < top) target = row;
    else if (row + 1 > top + vis) target = row + 1 - vis;
    else return;
    const mr = this.maxRow();
    target = Math.max(0, Math.min(mr, target));
    this.el.scrollTop = mr > 0 ? (target / mr) * this.maxScroll() : 0;
    this.render();
  }

  isRowVisible(row) {
    const top = this.topRow();
    return row >= Math.ceil(top) && row + 1 <= top + Math.floor(this.visibleRows());
  }

  schedule() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => { this.frame = 0; this.render(); });
  }

  render() {
    // A render now makes a scheduled one redundant.
    if (this.frame) { cancelAnimationFrame(this.frame); this.frame = 0; }
    const top = this.topRow();
    const first = Math.floor(top);
    const last = Math.min(this.count, first + Math.ceil(this.visibleRows()) + 2);
    this.rows.style.transform = `translateY(${-(top - first) * this.rowHeight}px)`;
    this.rows.innerHTML = this.count ? this.renderRows(first, last) : '';
    this.afterRender?.(this.rows);
  }
}
