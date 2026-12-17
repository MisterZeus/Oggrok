// The node tree that the parser produces and the views render.
//
// A node: { type, label, ranges: [[offset, length], ...], value, display, bits,
//           children, lazy, issues, issueCount, parent, expanded }
// `lazy` is an optional function that builds the children on first use, so that
// big files do not need a node for every lacing value or packet up front.
// `issueCount` counts issues in the node's whole subtree (including unbuilt lazy children).

export function makeNode(type, label, ranges = [], extra = {}) {
  return {
    type, label, ranges,
    value: undefined, display: undefined, bits: undefined,
    children: [], lazy: null, issues: [], issueCount: 0,
    parent: null, expanded: false,
    ...extra,
  };
}

export function addChild(parent, child) {
  child.parent = parent;
  parent.children.push(child);
  return child;
}

/** Leaf field covering one contiguous byte range. */
export function addField(parent, label, offset, length, value, display, extra = {}) {
  return addChild(parent, makeNode('field', label, [[offset, length]], { value, display, ...extra }));
}

export function childrenOf(node) {
  if (node.lazy) {
    const build = node.lazy;
    node.lazy = null;
    for (const c of build()) addChild(node, c);
  }
  return node.children;
}

export function hasChildren(node) { return !!node.lazy || node.children.length > 0; }

export function nodeStart(node) { return node.ranges.length ? node.ranges[0][0] : -1; }

export function nodeSize(node) {
  let s = 0;
  for (const r of node.ranges) s += r[1];
  return s;
}

export function containsOffset(node, offset) {
  for (const [o, l] of node.ranges) if (offset >= o && offset < o + l) return true;
  return false;
}

/** True if one of the node's ranges covers all of [offset, offset + length). */
export function coversSpan(node, offset, length = 1) {
  const end = offset + Math.max(1, length);
  for (const [o, l] of node.ranges) if (offset >= o && end <= o + l) return true;
  return false;
}

/** Merge sorted-or-not ranges into a sorted list with adjacent/overlapping ranges joined. */
export function mergeRanges(ranges) {
  const rs = ranges.filter(r => r[1] > 0).sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const [o, l] of rs) {
    const last = out[out.length - 1];
    if (last && o <= last[0] + last[1]) last[1] = Math.max(last[1], o + l - last[0]);
    else out.push([o, l]);
  }
  return out;
}

/**
 * The smallest node covering [offset, offset + length). Ties keep the first match, and
 * the tree is searched in child order (logical view before physical view). Only the
 * lazy children on the matching path get built.
 */
export function findDeepestAt(root, offset, length = 1) {
  if (!coversSpan(root, offset, length)) return null;
  let best = root;
  let bestSize = nodeSize(root);
  const visit = (node) => {
    for (const child of childrenOf(node)) {
      if (!coversSpan(child, offset, length)) continue;
      const size = nodeSize(child);
      // On a tie, a descendant of the current best wins (it is more specific);
      // otherwise the first match wins.
      if (size < bestSize || (size === bestSize && isAncestor(best, child))) { best = child; bestSize = size; }
      visit(child);
    }
  };
  visit(root);
  return best;
}

/**
 * Put `items` under `parent`, in lazily built groups of `size` when there are more than `size`.
 * `build(item)` makes the node for one item; `groupLabel(slice, startIndex)` labels a group.
 * `rangesOf(item)` and `issuesOf(item)` let groups know their bytes and issue count before they are built.
 */
export function addGrouped(parent, items, { size = 100, build, groupLabel, rangesOf, issuesOf, groupType = 'group' }) {
  if (items.length <= size) {
    for (const it of items) addChild(parent, build(it));
    return;
  }
  for (let i = 0; i < items.length; i += size) {
    const slice = items.slice(i, i + size);
    const g = makeNode(groupType, groupLabel(slice, i), mergeRanges(slice.flatMap(rangesOf)));
    g.issueCount = slice.reduce((n, it) => n + issuesOf(it), 0);
    g.lazy = () => slice.map(build);
    addChild(parent, g);
  }
}

/**
 * Hands each issue to the smallest node among `nodes` and their descendants that contains
 * the issue's first byte and is at least as long as the issue (a descendant wins a tie).
 * Sets `issueCount` on every node in those subtrees. Returns the issues that fit nowhere.
 */
export function placeIssues(nodes, issues) {
  const rest = [];
  for (const i of issues) {
    let best = null, bestSize = Infinity;
    const visit = n => {
      if (!containsOffset(n, i.offset)) return;
      const size = nodeSize(n);
      if (size < i.length) return;
      if (size <= bestSize) { best = n; bestSize = size; }
      for (const c of n.children) visit(c);
    };
    for (const n of nodes) visit(n);
    if (best) best.issues.push(i); else rest.push(i);
  }
  const count = n => (n.issueCount = n.issues.length + n.children.reduce((k, c) => k + count(c), 0));
  for (const n of nodes) count(n);
  return rest;
}

export function isAncestor(a, node) {
  for (let p = node.parent; p; p = p.parent) if (p === a) return true;
  return false;
}

/** Ancestors from the root down to (not including) the node. */
export function ancestors(node) {
  const out = [];
  for (let p = node.parent; p; p = p.parent) out.unshift(p);
  return out;
}
