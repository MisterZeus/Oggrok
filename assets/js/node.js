// The node tree that the parser produces and the views render.
//
// A node: { type, label, ranges: [[offset, length], ...], value, display, bits,
//           children, lazy, issues, issueCounts, parent, expanded, plain }
// `plain` marks a node whose label and display are text from the file (a tag): the UI shows
// them without glossary tooltips (D55).
// `lazy` is an optional function that builds the children on first use, so that
// big files do not need a node for every lacing value or packet up front.
// `issueCounts` ({error, warning, info}) counts issues in the node's whole subtree, by
// severity (including unbuilt lazy children). Nodes with no issues share ZERO_COUNTS.

export const ZERO_COUNTS = Object.freeze({ error: 0, warning: 0, info: 0 });

/** Adds `issues` to the counts `into` (a fresh object by default); unknown severities count as info. */
export function countIssues(issues, into = { error: 0, warning: 0, info: 0 }) {
  for (const i of issues) {
    if (i.severity === 'error') into.error++;
    else if (i.severity === 'warning') into.warning++;
    else into.info++;
  }
  return into;
}

/** Adds the counts `c` to `into`; returns `into`. */
export function addCounts(into, c) {
  into.error += c.error; into.warning += c.warning; into.info += c.info;
  return into;
}

/** Counts in `node`'s subtree, not counting the node's own issues. */
export function innerCounts(node) {
  const own = countIssues(node.issues);
  const c = node.issueCounts;
  return { error: c.error - own.error, warning: c.warning - own.warning, info: c.info - own.info };
}

export function totalCount(c) { return c.error + c.warning + c.info; }

export function makeNode(type, label, ranges = [], extra = {}) {
  return {
    type, label, ranges,
    value: undefined, display: undefined, bits: undefined,
    children: [], lazy: null, issues: [], issueCounts: ZERO_COUNTS,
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
 * `rangesOf(item)` and `issuesOf(item)` (an item's issue list) let groups know their bytes and issue counts before they are built.
 */
export function addGrouped(parent, items, { size = 100, build, groupLabel, rangesOf, issuesOf, groupType = 'group' }) {
  if (items.length <= size) {
    for (const it of items) addChild(parent, build(it));
    return;
  }
  for (let i = 0; i < items.length; i += size) {
    const slice = items.slice(i, i + size);
    const g = makeNode(groupType, groupLabel(slice, i), mergeRanges(slice.flatMap(rangesOf)));
    const counts = { error: 0, warning: 0, info: 0 };
    for (const it of slice) countIssues(issuesOf(it), counts);
    g.issueCounts = counts;
    g.lazy = () => slice.map(build);
    addChild(parent, g);
  }
}

/**
 * Hands each issue to the smallest node among `nodes` and their descendants that contains
 * the issue's first byte and is at least as long as the issue (a descendant wins a tie).
 * Sets `issueCounts` on every node in those subtrees. Returns the issues that fit nowhere.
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
  const count = n => {
    const c = countIssues(n.issues);
    for (const k of n.children) addCounts(c, count(k));
    return (n.issueCounts = c);
  };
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
