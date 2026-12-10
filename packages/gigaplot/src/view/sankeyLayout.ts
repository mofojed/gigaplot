import type { SeriesData } from '../model/PlotTypes';

/**
 * Which column a node goes in. `justify`, the default, puts nodes with
 * nothing flowing out in the last column, `left` puts each node as far left
 * as its inputs allow, `right` as far right as its outputs allow, and
 * `center` like `left`, but nodes with nothing flowing in sit just before
 * their first output.
 */
export type SankeyNodeAlign = 'justify' | 'left' | 'right' | 'center';

export interface SankeyLayoutOptions {
  /** Defaults to `justify`. */
  nodeAlign?: SankeyNodeAlign;
  /** Width in pixels of each node. */
  nodeWidth: number;
  /** Space in pixels between nodes in a column, less if they would not fit. */
  nodePadding: number;
  /** Passes that move nodes level with their links. Defaults to 6. */
  iterations?: number;
  /**
   * The last layout of the same diagram, for live data. Nodes keep their
   * order in each column while the links are the same ones, so they do not
   * jump about as values tick, and start from it when links come or go.
   */
  previous?: SankeyLayout;
}

/** A node laid out: the bar links flow into and out of. */
export interface SankeyNodeLayout {
  label: string;
  /** Total of the links flowing into it. */
  valueIn: number;
  /** Total of the links flowing out of it. */
  valueOut: number;
  /** The larger of `valueIn` and `valueOut`, which sizes it. */
  value: number;
  column: number;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  /** Indexes into the layout's links of those flowing in, top to bottom. */
  linksIn: number[];
  /** Indexes into the layout's links of those flowing out, top to bottom. */
  linksOut: number[];
}

/** A link laid out: a band from the right of one node to the left of another. */
export interface SankeyLinkLayout {
  /** Index of the node it flows from. */
  source: number;
  /** Index of the node it flows to. */
  target: number;
  value: number;
  /** Height of the band, in pixels. */
  width: number;
  /** Where it leaves its source, the right edge of the node. */
  x0: number;
  /** Middle of the band where it leaves its source. */
  y0: number;
  /** Where it reaches its target, the left edge of the node. */
  x1: number;
  /** Middle of the band where it reaches its target. */
  y1: number;
}

export interface SankeyLayout {
  /** Nodes in the order their names first appear. */
  nodes: SankeyNodeLayout[];
  /** Links in the order their ends first appear together. */
  links: SankeyLinkLayout[];
  /**
   * Links left out because they would close a loop, which a diagram that
   * flows one way cannot draw.
   */
  cyclicLinks: number;
}

/** The pixel rectangle a diagram is laid out in. */
export interface SankeyArea {
  left: number;
  top: number;
  width: number;
  height: number;
}

const DEFAULT_ITERATIONS = 6;

/** Nodes move less than this many pixels are left where they are. */
const MIN_MOVE = 1e-6;

/** Links narrower than this many pixels on each side are still hit by the cursor. */
const MIN_HIT_HALF_WIDTH = 2;

/** Bisection steps to find where along a link a cursor is. Plenty for a pixel. */
const LINK_HIT_STEPS = 24;

interface MergedLinks {
  labels: string[];
  sources: number[];
  targets: number[];
  values: number[];
}

/**
 * Sums rows sharing both ends into one link, numbering nodes in the order
 * their names first appear. Values that are not positive and links from a
 * node to itself are left out.
 */
function mergeLinks(data: SeriesData | undefined): MergedLinks {
  const merged: MergedLinks = {
    labels: [],
    sources: [],
    targets: [],
    values: [],
  };
  if (data?.labels == null || data.targets == null) {
    return merged;
  }
  const nodeIndexes = new Map<string, number>();
  const getNode = (label: string): number => {
    let index = nodeIndexes.get(label);
    if (index == null) {
      index = merged.labels.length;
      nodeIndexes.set(label, index);
      merged.labels.push(label);
    }
    return index;
  };
  const linkIndexes = new Map<string, number>();
  for (let i = 0; i < data.length; i += 1) {
    const value = data.y[i];
    const sourceLabel = data.labels[i];
    const targetLabel = data.targets[i];
    if (
      Number.isFinite(value) &&
      value > 0 &&
      sourceLabel != null &&
      targetLabel != null &&
      sourceLabel !== targetLabel
    ) {
      const source = getNode(sourceLabel);
      const target = getNode(targetLabel);
      const key = `${source},${target}`;
      const existing = linkIndexes.get(key);
      if (existing != null) {
        merged.values[existing] += value;
      } else {
        linkIndexes.set(key, merged.values.length);
        merged.sources.push(source);
        merged.targets.push(target);
        merged.values.push(value);
      }
    }
  }
  return merged;
}

/**
 * The links that close a loop: each link to a node still being walked from,
 * walking from nodes in order. Leaving them out leaves every other path.
 */
function findCyclicLinks(
  nodeCount: number,
  sources: readonly number[],
  targets: readonly number[]
): Set<number> {
  const outgoing: number[][] = Array.from({ length: nodeCount }, () => []);
  sources.forEach((source, link) => outgoing[source].push(link));
  const cyclic = new Set<number>();
  // 0 unvisited, 1 on the current path, 2 done
  const state = new Uint8Array(nodeCount);
  for (let start = 0; start < nodeCount; start += 1) {
    if (state[start] === 0) {
      // Walked with a stack of its own, so a long chain cannot overflow the call stack
      const stack: { node: number; next: number }[] = [
        { node: start, next: 0 },
      ];
      state[start] = 1;
      while (stack.length > 0) {
        const top = stack[stack.length - 1];
        const links = outgoing[top.node];
        if (top.next < links.length) {
          const link = links[top.next];
          top.next += 1;
          const target = targets[link];
          if (state[target] === 1) {
            cyclic.add(link);
          } else if (state[target] === 0) {
            state[target] = 1;
            stack.push({ node: target, next: 0 });
          }
        } else {
          state[top.node] = 2;
          stack.pop();
        }
      }
    }
  }
  return cyclic;
}

/** Longest path to each node from one with nothing flowing in, in topological order. */
function getDepths(
  nodes: readonly SankeyNodeLayout[],
  links: readonly SankeyLinkLayout[],
  isReversed: boolean
): number[] {
  const depths = new Array<number>(nodes.length).fill(0);
  const remaining = nodes.map(node =>
    isReversed ? node.linksOut.length : node.linksIn.length
  );
  const queue: number[] = [];
  remaining.forEach((count, node) => {
    if (count === 0) {
      queue.push(node);
    }
  });
  for (let head = 0; head < queue.length; head += 1) {
    const node = queue[head];
    const next = isReversed ? nodes[node].linksIn : nodes[node].linksOut;
    next.forEach(link => {
      const other = isReversed ? links[link].source : links[link].target;
      depths[other] = Math.max(depths[other], depths[node] + 1);
      remaining[other] -= 1;
      if (remaining[other] === 0) {
        queue.push(other);
      }
    });
  }
  return depths;
}

function assignColumns(
  nodes: SankeyNodeLayout[],
  links: readonly SankeyLinkLayout[],
  align: SankeyNodeAlign
): number {
  const depths = getDepths(nodes, links, false);
  const heights = getDepths(nodes, links, true);
  const maxDepth = Math.max(0, ...depths);
  nodes.forEach((node, i) => {
    let column = depths[i];
    if (align === 'right') {
      column = maxDepth - heights[i];
    } else if (align === 'justify') {
      column = node.linksOut.length > 0 ? depths[i] : maxDepth;
    } else if (align === 'center' && node.linksIn.length === 0) {
      column =
        node.linksOut.length > 0
          ? Math.min(...node.linksOut.map(link => depths[links[link].target])) -
            1
          : 0;
    }
    // eslint-disable-next-line no-param-reassign
    node.column = column;
  });
  return maxDepth + 1;
}

function byTop(nodes: readonly SankeyNodeLayout[]) {
  return (a: number, b: number) => nodes[a].y0 - nodes[b].y0 || a - b;
}

/** Orders each node's links by the height of the node at their other end. */
function sortNodeLinks(
  nodes: SankeyNodeLayout[],
  links: readonly SankeyLinkLayout[]
): void {
  const compare = byTop(nodes);
  nodes.forEach(node => {
    node.linksOut.sort((a, b) => compare(links[a].target, links[b].target));
    node.linksIn.sort((a, b) => compare(links[a].source, links[b].source));
  });
}

/** Where `target` would start for its link from `source` to run level. */
function getLevelTop(
  nodes: readonly SankeyNodeLayout[],
  links: readonly SankeyLinkLayout[],
  link: number
): number {
  const { source, target } = links[link];
  let y = nodes[source].y0;
  for (const other of nodes[source].linksOut) {
    if (other === link) {
      break;
    }
    y += links[other].width;
  }
  for (const other of nodes[target].linksIn) {
    if (other === link) {
      break;
    }
    y -= links[other].width;
  }
  return y;
}

/** Pushes a column's nodes apart, from its middle out, and back inside the area. */
function resolveCollisions(
  nodes: SankeyNodeLayout[],
  column: readonly number[],
  padding: number,
  top: number,
  bottom: number,
  alpha: number
): void {
  const moveBy = (node: SankeyNodeLayout, dy: number) => {
    // eslint-disable-next-line no-param-reassign
    node.y0 += dy;
    // eslint-disable-next-line no-param-reassign
    node.y1 += dy;
  };
  const pushDown = (from: number, start: number) => {
    let y = start;
    for (let i = from; i < column.length; i += 1) {
      const node = nodes[column[i]];
      const dy = (y - node.y0) * alpha;
      if (dy > MIN_MOVE) {
        moveBy(node, dy);
      }
      y = node.y1 + padding;
    }
  };
  const pushUp = (from: number, start: number) => {
    let y = start;
    for (let i = from; i >= 0; i -= 1) {
      const node = nodes[column[i]];
      const dy = (node.y1 - y) * alpha;
      if (dy > MIN_MOVE) {
        moveBy(node, -dy);
      }
      y = node.y0 - padding;
    }
  };
  const middle = column.length >> 1;
  const subject = nodes[column[middle]];
  pushUp(middle - 1, subject.y0 - padding);
  pushDown(middle + 1, subject.y1 + padding);
  pushUp(column.length - 1, bottom);
  pushDown(0, top);
}

/** Moves each node toward the height its links would run level at. */
function relax(
  nodes: SankeyNodeLayout[],
  links: readonly SankeyLinkLayout[],
  columns: number[][],
  isForward: boolean,
  alpha: number,
  beta: number,
  padding: number,
  top: number,
  bottom: number,
  isSorted: boolean
): void {
  const order = isForward
    ? columns.slice(1)
    : columns.slice(0, columns.length - 1).reverse();
  order.forEach(column => {
    column.forEach(index => {
      const node = nodes[index];
      let sum = 0;
      let weight = 0;
      const nodeLinks = isForward ? node.linksIn : node.linksOut;
      nodeLinks.forEach(link => {
        const { source, target, value } = links[link];
        // Links spanning more columns pull less, as they bend less
        const span = Math.abs(nodes[target].column - nodes[source].column);
        const w = value * Math.max(1, span);
        const levelTop = getLevelTop(nodes, links, link);
        // A source moves by however far its target is from level with it
        const y = isForward ? levelTop : node.y0 + nodes[target].y0 - levelTop;
        sum += y * w;
        weight += w;
      });
      if (weight > 0) {
        const dy = (sum / weight - node.y0) * alpha;
        node.y0 += dy;
        node.y1 += dy;
      }
    });
    if (isSorted) {
      column.sort(byTop(nodes));
    }
    resolveCollisions(nodes, column, padding, top, bottom, beta);
    sortNodeLinks(nodes, links);
  });
}

/**
 * Lays out a Sankey diagram of a `sankey` series in `area`: a column of
 * nodes per step along the longest path to it, each as tall as the larger
 * of its flows in and out, and a band per link from one to the next as tall
 * as its value.
 *
 * Rows sharing both ends are one link. Values that are not positive, links
 * from a node to itself, and links that would close a loop are left out.
 * Nodes are ordered in each column to keep links level, much as d3-sankey
 * does, so the same data always lays out the same way.
 */
export function layoutSankey(
  data: SeriesData | undefined,
  area: SankeyArea,
  options: SankeyLayoutOptions
): SankeyLayout {
  const merged = mergeLinks(data);
  const cyclic = findCyclicLinks(
    merged.labels.length,
    merged.sources,
    merged.targets
  );
  const nodes: SankeyNodeLayout[] = merged.labels.map(label => ({
    label,
    valueIn: 0,
    valueOut: 0,
    value: 0,
    column: 0,
    x0: 0,
    x1: 0,
    y0: 0,
    y1: 0,
    linksIn: [],
    linksOut: [],
  }));
  const links: SankeyLinkLayout[] = [];
  merged.values.forEach((value, i) => {
    if (cyclic.has(i)) {
      return;
    }
    const source = merged.sources[i];
    const target = merged.targets[i];
    nodes[source].linksOut.push(links.length);
    nodes[source].valueOut += value;
    nodes[target].linksIn.push(links.length);
    nodes[target].valueIn += value;
    links.push({
      source,
      target,
      value,
      width: 0,
      x0: 0,
      y0: 0,
      x1: 0,
      y1: 0,
    });
  });
  // Nodes whose every link closed a loop have nothing left to draw
  const kept = nodes
    .map((_node, i) => i)
    .filter(i => nodes[i].linksIn.length + nodes[i].linksOut.length > 0);
  if (kept.length < nodes.length) {
    const renumbered = new Map(kept.map((old, i) => [old, i]));
    links.forEach(link => {
      /* eslint-disable no-param-reassign */
      link.source = renumbered.get(link.source) as number;
      link.target = renumbered.get(link.target) as number;
      /* eslint-enable no-param-reassign */
    });
    const remaining = kept.map(i => nodes[i]);
    nodes.length = 0;
    nodes.push(...remaining);
  }
  nodes.forEach(node => {
    // eslint-disable-next-line no-param-reassign
    node.value = Math.max(node.valueIn, node.valueOut);
  });
  const layout = { nodes, links, cyclicLinks: cyclic.size };
  if (nodes.length === 0) {
    return layout;
  }

  const columnCount = assignColumns(
    nodes,
    links,
    options.nodeAlign ?? 'justify'
  );
  const columns: number[][] = Array.from({ length: columnCount }, () => []);
  nodes.forEach((node, i) => columns[node.column].push(i));
  const { previous } = options;
  const nodeOrder = previous != null ? getSankeyNodeOrder(previous) : undefined;
  const isOrderKept =
    previous != null && haveSameLinks(previous, { nodes, links });
  if (nodeOrder != null) {
    // Nodes laid out before take the places of each other in their old
    // order, and new nodes keep the places they first appear in
    columns.forEach(column => {
      const known = column.filter(i => nodeOrder.has(nodes[i].label));
      const sorted = [...known].sort(
        (a, b) =>
          (nodeOrder.get(nodes[a].label) as number) -
          (nodeOrder.get(nodes[b].label) as number)
      );
      let next = 0;
      column.forEach((i, slot) => {
        if (nodeOrder.has(nodes[i].label)) {
          // eslint-disable-next-line no-param-reassign
          column[slot] = sorted[next];
          next += 1;
        }
      });
    });
  }

  const top = area.top;
  const bottom = area.top + Math.max(0, area.height);
  const height = bottom - top;
  const tallest = Math.max(...columns.map(column => column.length));
  const padding = Math.max(
    0,
    Math.min(options.nodePadding, height / Math.max(1, tallest - 1) / 2)
  );
  // One scale for every column, fitting the fullest one
  const scale = Math.min(
    ...columns
      .filter(column => column.length > 0)
      .map(column => {
        const total = column.reduce((sum, i) => sum + nodes[i].value, 0);
        return (height - (column.length - 1) * padding) / total;
      })
  );
  const ky = Math.max(0, scale);

  const nodeWidth = Math.max(
    0,
    Math.min(options.nodeWidth, area.width / Math.max(1, columnCount))
  );
  const step =
    columnCount > 1 ? (area.width - nodeWidth) / (columnCount - 1) : 0;
  nodes.forEach(node => {
    /* eslint-disable no-param-reassign */
    node.x0 = area.left + node.column * step;
    node.x1 = node.x0 + nodeWidth;
    /* eslint-enable no-param-reassign */
  });
  links.forEach(link => {
    // eslint-disable-next-line no-param-reassign
    link.width = link.value * ky;
  });

  // Stacks each column from the top, then spreads its spare height evenly
  columns.forEach(column => {
    let y = top;
    column.forEach(i => {
      nodes[i].y0 = y;
      nodes[i].y1 = y + nodes[i].value * ky;
      y = nodes[i].y1 + padding;
    });
    const spare = (bottom - y + padding) / (column.length + 1);
    column.forEach((i, n) => {
      nodes[i].y0 += spare * (n + 1);
      nodes[i].y1 += spare * (n + 1);
    });
  });
  sortNodeLinks(nodes, links);

  const iterations = options.iterations ?? DEFAULT_ITERATIONS;
  for (let i = 0; i < iterations; i += 1) {
    const alpha = 0.99 ** i;
    const beta = Math.max(1 - alpha, (i + 1) / iterations);
    relax(
      nodes,
      links,
      columns,
      false,
      alpha,
      beta,
      padding,
      top,
      bottom,
      !isOrderKept
    );
    relax(
      nodes,
      links,
      columns,
      true,
      alpha,
      beta,
      padding,
      top,
      bottom,
      !isOrderKept
    );
  }

  nodes.forEach(node => {
    let y = node.y0;
    node.linksOut.forEach(index => {
      const link = links[index];
      link.x0 = node.x1;
      link.y0 = y + link.width / 2;
      y += link.width;
    });
    y = node.y0;
    node.linksIn.forEach(index => {
      const link = links[index];
      link.x1 = node.x0;
      link.y1 = y + link.width / 2;
      y += link.width;
    });
  });
  return layout;
}

/** True if two layouts have links between the same nodes, in the same order. */
function haveSameLinks(
  a: Pick<SankeyLayout, 'nodes' | 'links'>,
  b: Pick<SankeyLayout, 'nodes' | 'links'>
): boolean {
  return (
    a.nodes.length === b.nodes.length &&
    a.links.length === b.links.length &&
    a.links.every(
      (link, i) =>
        a.nodes[link.source].label === b.nodes[b.links[i].source].label &&
        a.nodes[link.target].label === b.nodes[b.links[i].target].label
    )
  );
}

/** The order of a layout's nodes, top to bottom in each column, by name. */
function getSankeyNodeOrder(layout: SankeyLayout): Map<string, number> {
  const order = new Map<string, number>();
  layout.nodes
    .map((_node, i) => i)
    .sort(
      (a, b) =>
        layout.nodes[a].column - layout.nodes[b].column ||
        layout.nodes[a].y0 - layout.nodes[b].y0 ||
        a - b
    )
    .forEach((i, rank) => order.set(layout.nodes[i].label, rank));
  return order;
}

/**
 * How far along a link's curve, from 0 to 1, it reaches `x`. Links are cubic
 * curves with both control points halfway across, level with their ends.
 */
function getLinkProgress(link: SankeyLinkLayout, x: number): number {
  const span = link.x1 - link.x0;
  if (span <= 0) {
    return 0;
  }
  const target = (x - link.x0) / span;
  let low = 0;
  let high = 1;
  for (let i = 0; i < LINK_HIT_STEPS; i += 1) {
    const t = (low + high) / 2;
    if (1.5 * t * (1 - t) + t * t * t < target) {
      low = t;
    } else {
      high = t;
    }
  }
  return (low + high) / 2;
}

/** The middle of a link's band at `x`, within its ends. */
export function getLinkCenter(link: SankeyLinkLayout, x: number): number {
  const t = getLinkProgress(link, x);
  return link.y0 + (link.y1 - link.y0) * (3 * t * t - 2 * t * t * t);
}

/** Index of the node under a point, or -1. */
export function findSankeyNode(
  layout: SankeyLayout,
  x: number,
  y: number
): number {
  const { nodes } = layout;
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    // Nodes of tiny flows are still a pixel tall to hover
    const middle = (node.y0 + node.y1) / 2;
    const half = Math.max(0.5, (node.y1 - node.y0) / 2);
    if (
      x >= node.x0 &&
      x <= node.x1 &&
      y >= middle - half &&
      y <= middle + half
    ) {
      return i;
    }
  }
  return -1;
}

/** Index of the link under a point, the last drawn where they overlap, or -1. */
export function findSankeyLink(
  layout: SankeyLayout,
  x: number,
  y: number
): number {
  const { links } = layout;
  for (let i = links.length - 1; i >= 0; i -= 1) {
    const link = links[i];
    if (x >= link.x0 && x <= link.x1) {
      const half = Math.max(MIN_HIT_HALF_WIDTH, link.width / 2);
      if (Math.abs(y - getLinkCenter(link, x)) <= half) {
        return i;
      }
    }
  }
  return -1;
}

/**
 * A diagram `t` of the way from `from` to `to`, from 0 to 1, matching nodes
 * by label and links by the labels of their ends. Nodes and links that are
 * new grow from nothing about their middles, and those that are gone shrink
 * to nothing, staying until `t` reaches 1.
 */
export function tweenSankeyLayout(
  from: SankeyLayout,
  to: SankeyLayout,
  t: number
): SankeyLayout {
  const lerp = (a: number, b: number): number => a + (b - a) * t;
  const flat = <T extends { y0: number; y1: number }>(item: T): T => {
    const middle = (item.y0 + item.y1) / 2;
    return { ...item, y0: middle, y1: middle };
  };
  const nodeOf = (a: SankeyNodeLayout, b: SankeyNodeLayout) => ({
    label: b.label,
    valueIn: lerp(a.valueIn, b.valueIn),
    valueOut: lerp(a.valueOut, b.valueOut),
    value: lerp(a.value, b.value),
    column: b.column,
    x0: lerp(a.x0, b.x0),
    x1: lerp(a.x1, b.x1),
    y0: lerp(a.y0, b.y0),
    y1: lerp(a.y1, b.y1),
    linksIn: [] as number[],
    linksOut: [] as number[],
  });
  const emptyNode = (node: SankeyNodeLayout): SankeyNodeLayout => ({
    ...flat(node),
    valueIn: 0,
    valueOut: 0,
    value: 0,
  });
  const emptyLink = (link: SankeyLinkLayout): SankeyLinkLayout => ({
    ...link,
    value: 0,
    width: 0,
  });
  const linkOf = (
    a: SankeyLinkLayout,
    b: SankeyLinkLayout,
    source: number,
    target: number
  ): SankeyLinkLayout => ({
    source,
    target,
    value: lerp(a.value, b.value),
    width: lerp(a.width, b.width),
    x0: lerp(a.x0, b.x0),
    y0: lerp(a.y0, b.y0),
    x1: lerp(a.x1, b.x1),
    y1: lerp(a.y1, b.y1),
  });
  const key = (layout: SankeyLayout, link: SankeyLinkLayout): string =>
    `${layout.nodes[link.source].label}\u0000${layout.nodes[link.target].label}`;

  const fromNodes = new Map(from.nodes.map(node => [node.label, node]));
  const nodes = to.nodes.map(node =>
    nodeOf(fromNodes.get(node.label) ?? emptyNode(node), node)
  );
  const indexes = new Map(nodes.map((node, i) => [node.label, i]));
  from.nodes.forEach(node => {
    if (!indexes.has(node.label)) {
      indexes.set(node.label, nodes.length);
      nodes.push(nodeOf(node, emptyNode(node)));
    }
  });
  const indexOf = (layout: SankeyLayout, node: number): number =>
    indexes.get(layout.nodes[node].label) ?? 0;

  const fromLinks = new Map(from.links.map(link => [key(from, link), link]));
  const toKeys = new Set(to.links.map(link => key(to, link)));
  const links = to.links.map(link =>
    linkOf(
      fromLinks.get(key(to, link)) ?? emptyLink(link),
      link,
      indexOf(to, link.source),
      indexOf(to, link.target)
    )
  );
  from.links.forEach(link => {
    if (!toKeys.has(key(from, link))) {
      links.push(
        linkOf(
          link,
          emptyLink(link),
          indexOf(from, link.source),
          indexOf(from, link.target)
        )
      );
    }
  });
  links.forEach((link, i) => {
    nodes[link.source].linksOut.push(i);
    nodes[link.target].linksIn.push(i);
  });
  return { nodes, links, cyclicLinks: to.cyclicLinks };
}
