import { SankeyDataSource } from '../sources/SankeyDataSource';
import { StaticDataSource } from '../sources/StaticDataSource';
import { seriesDataFromArrays } from '../model/PlotTypes';
import { defaultPlotTheme } from '../theme/PlotTheme';
import { SankeyView } from './SankeyView';
import { getLinkCenter } from './sankeyLayout';

function waitForIdle(view: SankeyView): Promise<void> {
  return new Promise(resolve => {
    view.addEventListener('idle', () => resolve());
  });
}

function nextFrame(): Promise<void> {
  return new Promise(resolve => {
    requestAnimationFrame(() => resolve());
  });
}

function makeSource(): SankeyDataSource {
  return new SankeyDataSource([
    {
      id: 'energy',
      name: 'Energy',
      sources: ['coal', 'gas', 'gas', 'power'],
      targets: ['power', 'power', 'heat', 'homes'],
      values: [4, 3, 2, 7],
    },
  ]);
}

/** The color and value of each node of the first diagram drawn, by name. */
function getNodes(view: SankeyView): Record<string, [string, number]> {
  const [diagram] = view.getDiagrams();
  return Object.fromEntries(
    diagram.layout.nodes.map((node, i) => [
      node.label,
      [diagram.colors[i], node.value],
    ])
  );
}

async function draw(view: SankeyView): Promise<void> {
  const idle = waitForIdle(view);
  await view.initialize();
  await idle;
  await nextFrame();
}

let container: HTMLDivElement;
let boundingRectSpy: jest.SpyInstance;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  boundingRectSpy = jest
    .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
    .mockReturnValue(new DOMRect(0, 0, 400, 300));
});

afterEach(() => {
  boundingRectSpy.mockRestore();
  container.remove();
});

it('draws a diagram of the source', async () => {
  const view = new SankeyView(container, makeSource());
  await draw(view);

  expect(container.getAttribute('data-dh-plot-renderer')).toBe('canvas');
  expect(container.getAttribute('data-dh-plot-status')).toBe('ready');
  const [diagram] = view.getDiagrams();
  expect(diagram.layout.nodes.map(node => node.label)).toEqual([
    'coal',
    'power',
    'gas',
    'heat',
    'homes',
  ]);
  expect(diagram.colors).toEqual(defaultPlotTheme.colorway.slice(0, 5));
  expect(diagram.layout.links).toHaveLength(4);
  view.destroy();
});

it('keeps each node in its color as a live diagram changes', async () => {
  const source = makeSource();
  const view = new SankeyView(container, source);
  await draw(view);
  const before = getNodes(view);

  // coal leaves, gas grows, and solar arrives
  source.setLinks(
    'energy',
    ['solar', 'gas', 'power'],
    ['power', 'power', 'homes'],
    [5, 6, 11]
  );
  await nextFrame();

  const after = getNodes(view);
  expect(Object.keys(after)).toEqual(['solar', 'power', 'gas', 'homes']);
  expect(after.gas).toEqual([before.gas[0], 6]);
  expect(after.power[0]).toBe(before.power[0]);
  // A new node takes the next color, rather than the one coal left
  expect(after.solar[0]).toBe(defaultPlotTheme.colorway[5]);
  view.destroy();
});

it('does not lose links set while the shape loads', async () => {
  const source = makeSource();
  const view = new SankeyView(container, source);
  const initialized = view.initialize();
  source.setLinks('energy', ['late'], ['later'], [3]);
  const idle = waitForIdle(view);
  await initialized;
  await idle;
  await nextFrame();

  expect(Object.keys(getNodes(view))).toEqual(['late', 'later']);
  view.destroy();
});

it('colors nodes from the series style before the colorway', async () => {
  const source = new SankeyDataSource([
    {
      id: 's',
      name: 'S',
      style: { nodeColors: { b: 'red' } },
      sources: ['a', 'b'],
      targets: ['b', 'c'],
      values: [1, 1],
    },
  ]);
  const view = new SankeyView(container, source);
  await draw(view);

  const nodes = getNodes(view);
  expect(nodes.b[0]).toBe('red');
  // Mapped nodes do not use up a color of the colorway
  expect(nodes.c[0]).toBe(defaultPlotTheme.colorway[1]);
  view.destroy();
});

it('reports the node or link under the cursor', async () => {
  const view = new SankeyView(container, makeSource());
  await draw(view);

  const { layout } = view.getDiagrams()[0];
  const power = layout.nodes.find(node => node.label === 'power');
  if (power == null) {
    throw new Error('No power node');
  }
  expect(
    view.findNodeOrLink((power.x0 + power.x1) / 2, (power.y0 + power.y1) / 2)
  ).toMatchObject({
    kind: 'node',
    label: 'power',
    valueIn: 7,
    valueOut: 7,
  });

  const link = layout.links[power.linksOut[0]];
  const x = (link.x0 + link.x1) / 2;
  const y = getLinkCenter(link, x);
  expect(view.findNodeOrLink(x, y)).toMatchObject({
    kind: 'link',
    seriesName: 'Energy',
    source: 'power',
    target: 'homes',
    value: 7,
  });
  expect(view.findNodeOrLink(1, 1)).toBeUndefined();

  const hovers: unknown[] = [];
  view.addEventListener('hover', ({ hover }) => hovers.push(hover));
  container.dispatchEvent(
    new MouseEvent('pointermove', { clientX: x, clientY: y })
  );
  await nextFrame();
  expect(hovers).toEqual([expect.objectContaining({ target: 'homes' })]);
  view.destroy();
});

it('draws several diagrams side by side, sharing colors by node', async () => {
  const source = new SankeyDataSource([
    { id: 'x', name: 'X', sources: ['a'], targets: ['b'], values: [1] },
    { id: 'y', name: 'Y', sources: ['b'], targets: ['a'], values: [1] },
  ]);
  const view = new SankeyView(container, source);
  await draw(view);

  const [first, second] = view.getDiagrams();
  expect(second.area.left).toBeGreaterThan(first.area.left + first.area.width);
  expect(first.title).toBeDefined();
  const colorOf = (diagram: typeof first, label: string) =>
    diagram.colors[diagram.layout.nodes.findIndex(n => n.label === label)];
  expect(colorOf(second, 'a')).toBe(colorOf(first, 'a'));
  view.destroy();
});

it('refuses series that are not sankey', async () => {
  const source = new StaticDataSource([
    {
      id: 'l',
      name: 'L',
      type: 'line',
      data: seriesDataFromArrays([0, 1], [0, 1]),
    },
  ]);
  const view = new SankeyView(container, source);
  await expect(view.initialize()).rejects.toThrow('cannot draw line');
  view.destroy();
});

it('moves nodes and links to new values when animating', async () => {
  let now = 1000;
  const nowSpy = jest.spyOn(performance, 'now').mockImplementation(() => now);
  const source = makeSource();
  const view = new SankeyView(container, source, {
    animation: { duration: 100 },
  });
  await draw(view);
  expect(getNodes(view).homes[1]).toBe(7);

  source.setLinks(
    'energy',
    ['coal', 'gas', 'gas', 'power'],
    ['power', 'power', 'heat', 'homes'],
    [4, 3, 2, 3]
  );
  now += 50;
  await nextFrame();
  expect(getNodes(view).homes[1]).toBeCloseTo(5);

  now += 100;
  await nextFrame();
  expect(getNodes(view).homes[1]).toBe(3);
  view.destroy();
  nowSpy.mockRestore();
});
