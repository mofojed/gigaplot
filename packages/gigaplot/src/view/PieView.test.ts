import { PieDataSource } from '../sources/PieDataSource';
import { StaticDataSource } from '../sources/StaticDataSource';
import { seriesDataFromArrays } from '../model/PlotTypes';
import { defaultPlotTheme } from '../theme/PlotTheme';
import { PieView } from './PieView';

function waitForIdle(view: PieView): Promise<void> {
  return new Promise(resolve => {
    view.addEventListener('idle', () => resolve());
  });
}

function nextFrame(): Promise<void> {
  return new Promise(resolve => {
    requestAnimationFrame(() => resolve());
  });
}

function makeSource(): PieDataSource {
  return new PieDataSource([
    {
      id: 'sales',
      name: 'Sales',
      labels: ['a', 'b', 'c'],
      values: [1, 2, 5],
    },
  ]);
}

/** Each slice of the first pie drawn, by label, with its color and value. */
function getSlices(view: PieView): Record<string, [string, number]> {
  const [pie] = view.getPies();
  return Object.fromEntries(
    pie.layout.slices.map((slice, i) => [
      slice.label,
      [pie.colors[i], slice.value],
    ])
  );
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

it('draws a pie of the source, largest slice first', async () => {
  const view = new PieView(container, makeSource());
  const idle = waitForIdle(view);
  await view.initialize();
  await idle;
  await nextFrame();

  expect(container.getAttribute('data-dh-plot-renderer')).toBe('canvas');
  expect(container.getAttribute('data-dh-plot-status')).toBe('ready');
  const [pie] = view.getPies();
  expect(pie.layout.slices.map(slice => slice.label)).toEqual(['c', 'b', 'a']);
  expect(pie.colors).toEqual(defaultPlotTheme.colorway.slice(0, 3));
  expect(pie.geometry.radius).toBeGreaterThan(0);
  view.destroy();
});

it('keeps each label in its color as a live pie changes', async () => {
  const source = makeSource();
  const view = new PieView(container, source);
  const idle = waitForIdle(view);
  await view.initialize();
  await idle;
  await nextFrame();
  const before = getSlices(view);

  // a overtakes c, c leaves, and d arrives
  source.setSlices('sales', ['a', 'b', 'd'], [9, 2, 4]);
  await nextFrame();

  const after = getSlices(view);
  expect(view.getPies()[0].layout.slices.map(slice => slice.label)).toEqual([
    'a',
    'd',
    'b',
  ]);
  expect(after.a).toEqual([before.a[0], 9]);
  expect(after.b[0]).toBe(before.b[0]);
  // A new label takes the next color, rather than the one c left
  expect(after.d[0]).toBe(defaultPlotTheme.colorway[3]);

  source.setSlices('sales', ['c', 'a'], [1, 1]);
  await nextFrame();
  expect(getSlices(view).c[0]).toBe(before.c[0]);
  view.destroy();
});

it('does not lose slices set while the shape loads', async () => {
  const source = makeSource();
  const view = new PieView(container, source);
  const initialized = view.initialize();
  source.setSlices('sales', ['late'], [3]);
  const idle = waitForIdle(view);
  await initialized;
  await idle;
  await nextFrame();

  expect(Object.keys(getSlices(view))).toEqual(['late']);
  view.destroy();
});

it('colors slices from the series style before the colorway', async () => {
  const source = new PieDataSource([
    {
      id: 'p',
      name: 'P',
      style: { sliceColors: { b: 'red' } },
      labels: ['a', 'b', 'c'],
      values: [3, 2, 1],
    },
  ]);
  const view = new PieView(container, source);
  const idle = waitForIdle(view);
  await view.initialize();
  await idle;
  await nextFrame();

  const slices = getSlices(view);
  expect(slices.b[0]).toBe('red');
  // Mapped labels do not use up a color of the colorway
  expect(slices.c[0]).toBe(defaultPlotTheme.colorway[1]);
  view.destroy();
});

it('reports the slice under the cursor', async () => {
  const view = new PieView(container, makeSource(), {
    legendPosition: 'overlay',
  });
  const idle = waitForIdle(view);
  await view.initialize();
  await idle;
  await nextFrame();

  const { centerX, centerY, radius } = view.getPies()[0].geometry;
  // c, the largest, starts at 12 o'clock and runs clockwise past 3
  const hover = view.findSlice(centerX + radius / 2, centerY);
  expect(hover).toMatchObject({
    seriesId: 'sales',
    seriesName: 'Sales',
    label: 'c',
    value: 5,
    fraction: 5 / 8,
  });
  expect(view.findSlice(1, 1)).toBeUndefined();

  const hovers: unknown[] = [];
  view.addEventListener('hover', ({ hover: next }) => hovers.push(next));
  container.dispatchEvent(
    new MouseEvent('pointermove', {
      clientX: centerX + radius / 2,
      clientY: centerY,
    })
  );
  await nextFrame();
  expect(hovers).toEqual([expect.objectContaining({ label: 'c' })]);
  view.destroy();
});

it('draws several pies side by side, sharing colors by label', async () => {
  const source = new PieDataSource([
    { id: 'x', name: 'X', labels: ['a', 'b'], values: [2, 1] },
    { id: 'y', name: 'Y', labels: ['b', 'a'], values: [5, 1] },
  ]);
  const view = new PieView(container, source);
  const idle = waitForIdle(view);
  await view.initialize();
  await idle;
  await nextFrame();

  const [first, second] = view.getPies();
  expect(second.geometry.centerX).toBeGreaterThan(first.geometry.centerX);
  expect(first.title).toBeDefined();
  expect(
    second.colors[second.layout.slices.findIndex(s => s.label === 'a')]
  ).toBe(first.colors[first.layout.slices.findIndex(s => s.label === 'a')]);
  view.destroy();
});

it('refuses series that are not pies', async () => {
  const source = new StaticDataSource([
    {
      id: 'l',
      name: 'L',
      type: 'line',
      data: seriesDataFromArrays([0, 1], [0, 1]),
    },
  ]);
  const view = new PieView(container, source);
  await expect(view.initialize()).rejects.toThrow('cannot draw line');
  view.destroy();
});

it('moves slices to their new sizes, growing new ones and shrinking old ones', async () => {
  let now = 1000;
  const nowSpy = jest.spyOn(performance, 'now').mockImplementation(() => now);
  const source = makeSource();
  const view = new PieView(container, source, { animation: { duration: 100 } });
  const idle = waitForIdle(view);
  await view.initialize();
  await idle;
  await nextFrame();

  source.setSlices('sales', ['a', 'b', 'd'], [1, 2, 5]);
  now += 50;
  await nextFrame();
  const halfway = getSlices(view);
  expect(halfway.d[1]).toBeCloseTo(2.5);
  expect(halfway.c[1]).toBeCloseTo(2.5);

  now += 100;
  await nextFrame();
  expect(Object.keys(getSlices(view)).sort()).toEqual(['a', 'b', 'd']);
  view.destroy();
  nowSpy.mockRestore();
});

it('hides a label clicked in the legend, keeping the colors of the rest', async () => {
  const view = new PieView(container, makeSource(), {
    legendPosition: 'overlay',
  });
  const idle = waitForIdle(view);
  await view.initialize();
  await idle;
  await nextFrame();
  const before = getSlices(view);
  const onLegendClick = jest.fn();
  view.addEventListener('legendclick', onLegendClick);

  // The first entry of the legend across the top is the largest slice, c
  container.dispatchEvent(
    new MouseEvent('pointerdown', { clientX: 12, clientY: 10 })
  );
  container.dispatchEvent(
    new MouseEvent('click', { clientX: 12, clientY: 10, detail: 1 })
  );
  await nextFrame();

  expect(onLegendClick).toHaveBeenCalledWith(
    expect.objectContaining({ seriesId: 'c', name: 'c' })
  );
  expect(view.getHiddenSeries()).toEqual(['c']);
  const after = getSlices(view);
  expect(Object.keys(after)).toEqual(['b', 'a']);
  expect(after.a[0]).toBe(before.a[0]);
  expect(after.b[0]).toBe(before.b[0]);
  view.destroy();
});

it('reports the slice clicked', async () => {
  const view = new PieView(container, makeSource());
  const idle = waitForIdle(view);
  await view.initialize();
  await idle;
  await nextFrame();
  const { centerX, centerY, radius } = view.getPies()[0].geometry;
  const onClick = jest.fn();
  view.addEventListener('click', onClick);

  const at = { clientX: centerX + radius / 2, clientY: centerY };
  container.dispatchEvent(new MouseEvent('pointerdown', at));
  container.dispatchEvent(new MouseEvent('click', { ...at, detail: 1 }));
  expect(onClick).toHaveBeenCalledWith(
    expect.objectContaining({ seriesId: 'sales', label: 'c', value: 5 })
  );
  view.destroy();
});
