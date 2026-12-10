import { sankeySeriesData } from '../model/PlotTypes';
import { createRandom } from '../sources/createRandom';
import {
  findSankeyLink,
  findSankeyNode,
  getLinkCenter,
  layoutSankey,
  tweenSankeyLayout,
  type SankeyLayout,
  type SankeyNodeAlign,
} from './sankeyLayout';

const AREA = { left: 10, top: 20, width: 400, height: 300 };
const OPTIONS = { nodeWidth: 20, nodePadding: 10 };

function layout(
  links: [string, string, number][],
  nodeAlign?: SankeyNodeAlign
): SankeyLayout {
  return layoutSankey(
    sankeySeriesData(
      links.map(([source]) => source),
      links.map(([, target]) => target),
      links.map(([, , value]) => value)
    ),
    AREA,
    { ...OPTIONS, nodeAlign }
  );
}

function columns(result: SankeyLayout): Record<string, number> {
  return Object.fromEntries(
    result.nodes.map(node => [node.label, node.column])
  );
}

describe('layoutSankey', () => {
  it('merges links sharing both ends, leaving out empty values and self links', () => {
    const result = layout([
      ['a', 'b', 1],
      ['a', 'b', 2],
      ['b', 'c', 3],
      ['c', 'c', 5],
      ['a', 'c', 0],
      ['a', 'c', Number.NaN],
    ]);
    expect(result.nodes.map(node => node.label)).toEqual(['a', 'b', 'c']);
    expect(result.links.map(link => link.value)).toEqual([3, 3]);
    expect(result.nodes.map(node => [node.valueIn, node.valueOut])).toEqual([
      [0, 3],
      [3, 3],
      [3, 0],
    ]);
  });

  it('places nodes in columns by how they are aligned', () => {
    const links: [string, string, number][] = [
      ['a', 'b', 2],
      ['b', 'c', 2],
      ['d', 'c', 1],
      ['a', 'e', 1],
    ];
    expect(columns(layout(links, 'justify'))).toEqual({
      a: 0,
      b: 1,
      c: 2,
      d: 0,
      e: 2,
    });
    expect(columns(layout(links, 'left'))).toEqual({
      a: 0,
      b: 1,
      c: 2,
      d: 0,
      e: 1,
    });
    expect(columns(layout(links, 'right'))).toEqual({
      a: 0,
      b: 1,
      c: 2,
      d: 1,
      e: 2,
    });
    expect(columns(layout(links, 'center'))).toEqual({
      a: 0,
      b: 1,
      c: 2,
      d: 1,
      e: 1,
    });
  });

  it('sizes nodes and links by value, stacking links at each node', () => {
    const result = layout([
      ['a', 'x', 3],
      ['b', 'x', 1],
      ['x', 'y', 4],
    ]);
    const [a, x, b, y] = result.nodes;
    const height = (node: { y0: number; y1: number }) => node.y1 - node.y0;
    expect(height(x)).toBeCloseTo(height(a) + height(b));
    expect(height(y)).toBeCloseTo(height(x));
    expect(height(a)).toBeCloseTo(3 * height(b));

    // Links flowing into x fill it, top to bottom, without gaps
    const into = x.linksIn.map(i => result.links[i]);
    expect(into[0].y1 - into[0].width / 2).toBeCloseTo(x.y0);
    expect(into[1].y1 - into[1].width / 2).toBeCloseTo(
      into[0].y1 + into[0].width / 2
    );
    expect(into[1].y1 + into[1].width / 2).toBeCloseTo(x.y1);
    // Links leave the right of their source and reach the left of their target
    expect(into[0].x0).toBe(result.nodes[result.links[x.linksIn[0]].source].x1);
    expect(into[0].x1).toBe(x.x0);
  });

  it('keeps nodes inside the area, apart in each column', () => {
    const links: [string, string, number][] = [];
    for (let i = 0; i < 12; i += 1) {
      links.push([`s${i}`, `t${i % 4}`, 1 + (i % 5)]);
      links.push([`t${i % 4}`, `u${i % 3}`, 1 + (i % 3)]);
    }
    const result = layout(links);
    const byColumn = new Map<number, typeof result.nodes>();
    result.nodes.forEach(node => {
      expect(node.x0).toBeGreaterThanOrEqual(AREA.left);
      expect(node.x1).toBeLessThanOrEqual(AREA.left + AREA.width + 1e-9);
      expect(node.y0).toBeGreaterThanOrEqual(AREA.top - 1e-6);
      expect(node.y1).toBeLessThanOrEqual(AREA.top + AREA.height + 1e-6);
      byColumn.set(node.column, [...(byColumn.get(node.column) ?? []), node]);
    });
    byColumn.forEach(nodes => {
      const sorted = [...nodes].sort((a, b) => a.y0 - b.y0);
      for (let i = 1; i < sorted.length; i += 1) {
        expect(sorted[i].y0).toBeGreaterThanOrEqual(sorted[i - 1].y1 - 1e-6);
      }
    });
  });

  it('leaves out links that would close a loop', () => {
    const result = layout([
      ['a', 'b', 2],
      ['b', 'c', 2],
      ['c', 'a', 1],
    ]);
    expect(result.cyclicLinks).toBe(1);
    expect(
      result.links.map(
        link =>
          `${result.nodes[link.source].label}${result.nodes[link.target].label}`
      )
    ).toEqual(['ab', 'bc']);
  });

  it('lays out the same data the same way', () => {
    const links: [string, string, number][] = [
      ['a', 'x', 5],
      ['b', 'x', 2],
      ['b', 'y', 4],
      ['x', 'z', 7],
      ['y', 'z', 4],
    ];
    expect(layout(links)).toEqual(layout(links));
  });

  it('keeps nodes in order while only values change, given the last layout', () => {
    const pairs: [string, string][] = [
      ['web', 'nyse'],
      ['web', 'nasdaq'],
      ['mobile', 'nyse'],
      ['mobile', 'nasdaq'],
      ['mobile', 'cboe'],
      ['api', 'nasdaq'],
      ['api', 'cboe'],
      ['api', 'iex'],
      ['nyse', 'filled'],
      ['nyse', 'cancelled'],
      ['nasdaq', 'filled'],
      ['nasdaq', 'partial'],
      ['cboe', 'filled'],
      ['iex', 'partial'],
    ];
    const getOrder = (result: SankeyLayout) =>
      [...result.nodes]
        .sort((a, b) => a.column - b.column || a.y0 - b.y0)
        .map(node => node.label)
        .join();
    const random = createRandom(3);
    let values = pairs.map(() => 50 + random() * 100);
    let previous = layout(pairs.map(([s, t], i) => [s, t, values[i]]));
    const order = getOrder(previous);
    let isReordered = false;
    for (let tick = 0; tick < 200; tick += 1) {
      values = values.map(v => v * (1 + (random() * 2 - 1) * 0.1));
      const data = sankeySeriesData(
        pairs.map(([s]) => s),
        pairs.map(([, t]) => t),
        values
      );
      previous = layoutSankey(data, AREA, { ...OPTIONS, previous });
      expect(getOrder(previous)).toBe(order);
      isReordered ||= getOrder(layoutSankey(data, AREA, OPTIONS)) !== order;
    }
    // Laid out afresh, the same values would have moved nodes about
    expect(isReordered).toBe(true);

    // A new link may settle on another order, starting from the last
    const added = layoutSankey(
      sankeySeriesData(
        [...pairs.map(([s]) => s), 'desk'],
        [...pairs.map(([, t]) => t), 'nyse'],
        [...values, 10]
      ),
      AREA,
      { ...OPTIONS, previous }
    );
    expect(added.nodes.map(node => node.label)).toContain('desk');
  });

  it('is empty without links', () => {
    const result = layoutSankey(undefined, AREA, OPTIONS);
    expect(result.nodes).toEqual([]);
    expect(result.links).toEqual([]);
  });
});

describe('hit testing', () => {
  const result = layout([
    ['a', 'b', 1],
    ['a', 'c', 3],
  ]);

  it('finds the node under a point', () => {
    const [, b] = result.nodes;
    expect(findSankeyNode(result, (b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2)).toBe(
      1
    );
    expect(findSankeyNode(result, b.x0 - 5, (b.y0 + b.y1) / 2)).toBe(-1);
  });

  it('finds the link under a point along its curve', () => {
    result.links.forEach((link, i) => {
      const x = (link.x0 + link.x1) / 2;
      const y = getLinkCenter(link, x);
      expect(y).toBeCloseTo((link.y0 + link.y1) / 2);
      expect(findSankeyLink(result, x, y)).toBe(i);
      expect(getLinkCenter(link, link.x0)).toBeCloseTo(link.y0);
      expect(getLinkCenter(link, link.x1)).toBeCloseTo(link.y1);
    });
    expect(findSankeyLink(result, AREA.left - 1, AREA.top)).toBe(-1);
  });
});

it('tweens nodes and links by name, growing new ones and shrinking old ones', () => {
  const from = layoutSankey(sankeySeriesData(['a'], ['b'], [4]), AREA, OPTIONS);
  const to = layoutSankey(sankeySeriesData(['a'], ['c'], [4]), AREA, OPTIONS);
  const half = tweenSankeyLayout(from, to, 0.5);

  expect(half.nodes.map(node => node.label)).toEqual(['a', 'c', 'b']);
  const [a, c, b] = half.nodes;
  expect(a.value).toBe(4);
  expect(c.value).toBe(2);
  expect(b.value).toBe(2);
  // The new link and the old one each carry half
  expect(half.links.map(link => link.value)).toEqual([2, 2]);
  expect(half.links.map(link => half.nodes[link.target].label)).toEqual([
    'c',
    'b',
  ]);
  expect(a.linksOut).toEqual([0, 1]);
  expect(c.linksIn).toEqual([0]);
  expect(b.linksIn).toEqual([1]);
});
