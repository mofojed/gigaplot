import {
  seriesDataFromArrays,
  type Bounds,
  type SeriesData,
} from '../model/PlotTypes';
import type {
  PlotRenderer,
  PlotRendererFactory,
} from '../renderers/PlotRenderer';
import { RendererRegistry } from '../renderers/RendererRegistry';
import { StaticDataSource } from '../sources/StaticDataSource';
import { PlotView, type PlotClick, type PlotRelayout } from './PlotView';
import type { PlotLegendClickEvent } from './legendInteraction';

class TestDataSource extends StaticDataSource {
  pushBounds(bounds: Bounds): void {
    this.fireShapeChanged({ ...this.buildShape(), bounds });
  }
}

/** A mock renderer that keeps its data, so clicks can hit test it. */
function makeRenderer(): PlotRenderer {
  const data = new Map<string, SeriesData>();
  return {
    name: 'mock',
    capabilities: {
      seriesTypes: ['scatter', 'line'],
      incrementalUpdates: true,
    },
    initialize: jest.fn(async () => undefined),
    setShape: jest.fn(),
    setSeriesData: jest.fn((id: string, seriesData: SeriesData) => {
      data.set(id, seriesData);
    }),
    getSeriesData: jest.fn((id: string) => data.get(id)),
    applyDeltas: jest.fn(),
    setViewport: jest.fn(),
    setTheme: jest.fn(),
    resize: jest.fn(),
    render: jest.fn(),
    destroy: jest.fn(),
  };
}

function makeRegistry(renderer: PlotRenderer): RendererRegistry {
  const factory: PlotRendererFactory = {
    name: 'mock',
    capabilities: renderer.capabilities,
    isSupported: async () => true,
    create: () => renderer,
  };
  const registry = new RendererRegistry();
  registry.register(factory);
  return registry;
}

function makeSource(): TestDataSource {
  return new TestDataSource([
    {
      id: 'a',
      name: 'A',
      type: 'scatter',
      data: seriesDataFromArrays([0, 1, 2], [0, 1, 0]),
    },
    {
      id: 'b',
      name: 'B',
      type: 'scatter',
      data: seriesDataFromArrays([0, 1, 2], [2, 3, 2]),
    },
    {
      id: 'c',
      name: 'C',
      type: 'scatter',
      data: seriesDataFromArrays([0, 1, 2], [1, 2, 1]),
    },
  ]);
}

function animationFrame(): Promise<void> {
  return new Promise(resolve => {
    requestAnimationFrame(() => resolve());
  });
}

let container: HTMLDivElement;
let spies: jest.SpyInstance[];

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  // jsdom cannot measure text, so give the canvases a context that can
  const context = new Proxy(
    { measureText: (text: string) => ({ width: text.length * 7 }) },
    { get: (target, key) => Reflect.get(target, key) ?? (() => undefined) }
  );
  spies = [
    jest
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockReturnValue(new DOMRect(0, 0, 800, 600)),
    jest
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue(context as never),
  ];
  container.setPointerCapture = jest.fn();
  container.hasPointerCapture = jest.fn(() => true);
  container.releasePointerCapture = jest.fn();
});

afterEach(() => {
  spies.forEach(spy => spy.mockRestore());
  container.remove();
});

async function createView(
  options: ConstructorParameters<typeof PlotView>[2] = {},
  source = makeSource()
): Promise<{ view: PlotView; renderer: PlotRenderer }> {
  const renderer = makeRenderer();
  const view = new PlotView(container, source, {
    registry: makeRegistry(renderer),
    legendPosition: 'right',
    ...options,
  });
  const idle = new Promise<void>(resolve => {
    view.addEventListener('idle', () => resolve());
  });
  await view.initialize();
  await idle;
  view.setViewport({ xMin: 0, xMax: 2, yMin: 0, yMax: 3 });
  await animationFrame();
  return { view, renderer };
}

function pointer(type: string, x: number, y: number, init?: MouseEventInit) {
  // jsdom has no PointerEvent, and pointer capture needs a real pointer
  const event = new MouseEvent(type, { clientX: x, clientY: y, ...init });
  Object.assign(event, { pointerId: 1 });
  container.dispatchEvent(event);
}

/** Presses and releases at a point, as a click, the `detail`th in a row. */
function click(x: number, y: number, detail = 1): void {
  pointer('pointerdown', x, y);
  pointer('pointerup', x, y);
  pointer('click', x, y, { detail });
}

/** The middle of a series' entry in the legend beside the plot. */
function legendEntry(view: PlotView, index: number): [number, number] {
  const area = view.getPlotArea();
  // Font size 11 and a 6 pixel gap between rows
  const rowHeight = 17;
  return [
    area.left + area.width + 16 + 8,
    area.top + rowHeight * index + rowHeight / 2,
  ];
}

/** A point in data units, in pixels from the container. */
function toPixels(view: PlotView, x: number, y: number): [number, number] {
  const area = view.getPlotArea();
  const { xMin, xMax, yMin, yMax } = view.getViewport();
  return [
    area.left + ((x - xMin) / (xMax - xMin)) * area.width,
    area.top + ((yMax - y) / (yMax - yMin)) * area.height,
  ];
}

function lastShapeHidden(renderer: PlotRenderer): string[] {
  const calls = (renderer.setShape as jest.Mock).mock.calls;
  const shape = calls[calls.length - 1][0];
  return shape.series
    .filter((series: { hidden?: boolean }) => series.hidden === true)
    .map((series: { id: string }) => series.id);
}

describe('legend', () => {
  it('hides and shows a series when its entry is clicked', async () => {
    const { view, renderer } = await createView();
    const onLegendClick = jest.fn();
    const onVisibility = jest.fn();
    view.addEventListener('legendclick', onLegendClick);
    view.addEventListener('visibilitychanged', onVisibility);

    click(...legendEntry(view, 1));
    expect(onLegendClick).toHaveBeenCalledWith(
      expect.objectContaining({ seriesId: 'b', name: 'B', hiddenSeries: [] })
    );
    expect(view.getHiddenSeries()).toEqual(['b']);
    expect(lastShapeHidden(renderer)).toEqual(['b']);
    expect(onVisibility).toHaveBeenLastCalledWith({ hiddenSeries: ['b'] });

    await animationFrame();
    click(...legendEntry(view, 1));
    expect(view.getHiddenSeries()).toEqual([]);
    view.destroy();
  });

  it('keeps the series when the click is prevented', async () => {
    const { view } = await createView();
    view.addEventListener('legendclick', event => event.preventDefault());
    click(...legendEntry(view, 0));
    expect(view.getHiddenSeries()).toEqual([]);
    view.destroy();
  });

  it('isolates a series on a double click, and shows all on another', async () => {
    const { view } = await createView();
    const onDoubleClick = jest.fn();
    view.addEventListener('legenddoubleclick', onDoubleClick);

    const entry = legendEntry(view, 1);
    click(...entry, 1);
    await animationFrame();
    click(...entry, 2);
    expect(onDoubleClick).toHaveBeenCalledTimes(1);
    expect(view.getHiddenSeries()).toEqual(['a', 'c']);

    await animationFrame();
    click(...entry, 1);
    await animationFrame();
    click(...entry, 2);
    expect(view.getHiddenSeries()).toEqual([]);
    view.destroy();
  });

  it('does not reset the viewport or pan when its entries are clicked', async () => {
    const { view } = await createView();
    const before = view.getViewport();
    const entry = legendEntry(view, 0);
    pointer('pointerdown', ...entry);
    pointer('pointermove', entry[0] - 50, entry[1]);
    pointer('pointerup', entry[0] - 50, entry[1]);
    pointer('dblclick', ...entry);
    expect(view.getViewport()).toEqual(before);
    view.destroy();
  });

  it('leaves hidden series out of clicks', async () => {
    const { view } = await createView();
    const onClick = jest.fn();
    view.addEventListener('click', onClick);
    view.setHiddenSeries(['b']);
    await animationFrame();

    click(...toPixels(view, 1, 3));
    expect(onClick).toHaveBeenLastCalledWith(
      expect.objectContaining({ points: [] })
    );
    view.destroy();
  });
});

describe('click', () => {
  it('reports the point clicked, in data units', async () => {
    const { view } = await createView();
    const clicks: PlotClick[] = [];
    view.addEventListener('click', detail => clicks.push(detail));

    click(...toPixels(view, 1, 3));
    expect(clicks).toHaveLength(1);
    expect(clicks[0].x).toBeCloseTo(1);
    expect(clicks[0].y).toBeCloseTo(3);
    expect(clicks[0].points).toEqual([
      expect.objectContaining({ seriesId: 'b', name: 'B', x: 1, y: 3 }),
    ]);
    view.destroy();
  });

  it('reports a click on nothing with where it was', async () => {
    const { view } = await createView();
    const onClick = jest.fn();
    view.addEventListener('click', onClick);
    click(...toPixels(view, 0.5, 2.5));
    expect(onClick).toHaveBeenCalledWith(
      expect.objectContaining({
        x: expect.closeTo(0.5),
        y: expect.closeTo(2.5),
        points: [],
      })
    );
    view.destroy();
  });

  it('is not fired by a drag', async () => {
    const { view } = await createView();
    const onClick = jest.fn();
    view.addEventListener('click', onClick);
    const [x, y] = toPixels(view, 1, 1);
    pointer('pointerdown', x, y);
    pointer('pointermove', x + 40, y);
    pointer('pointerup', x + 40, y);
    pointer('click', x + 40, y, { detail: 1 });
    expect(onClick).not.toHaveBeenCalled();
    view.destroy();
  });
});

describe('relayout', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('fires once a drag ends, with every axis range', async () => {
    const { view } = await createView();
    const relayouts: PlotRelayout[] = [];
    view.addEventListener('relayout', detail => relayouts.push(detail));
    const [x, y] = toPixels(view, 1, 1);
    pointer('pointerdown', x, y);
    pointer('pointermove', x - 100, y);
    pointer('pointermove', x - 200, y);
    expect(relayouts).toHaveLength(0);
    pointer('pointerup', x - 200, y);
    expect(relayouts).toHaveLength(1);
    const { viewport, axes } = relayouts[0];
    expect(viewport).toEqual(view.getViewport());
    expect(axes.x).toEqual({ min: viewport.xMin, max: viewport.xMax });
    expect(axes.y).toEqual({ min: viewport.yMin, max: viewport.yMax });
    view.destroy();
  });

  it('fires once the wheel stops, or a reset settles', async () => {
    const { view } = await createView();
    const onRelayout = jest.fn();
    view.addEventListener('relayout', onRelayout);
    jest.useFakeTimers();
    view.resetViewport();
    jest.advanceTimersByTime(300);
    expect(onRelayout).toHaveBeenCalledTimes(1);

    const [x, y] = toPixels(view, 1, 1);
    container.dispatchEvent(
      new WheelEvent('wheel', { clientX: x, clientY: y, deltaY: -100 })
    );
    jest.advanceTimersByTime(100);
    container.dispatchEvent(
      new WheelEvent('wheel', { clientX: x, clientY: y, deltaY: -100 })
    );
    jest.advanceTimersByTime(100);
    expect(onRelayout).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(200);
    expect(onRelayout).toHaveBeenCalledTimes(2);
    view.destroy();
  });

  it('does not fire as the plot follows its data', async () => {
    const source = makeSource();
    const { view } = await createView({}, source);
    view.resetViewport();
    const onRelayout = jest.fn();
    const onViewport = jest.fn();
    view.addEventListener('relayout', onRelayout);
    jest.useFakeTimers();
    jest.advanceTimersByTime(300);
    onRelayout.mockClear();
    view.addEventListener('viewportchanged', onViewport);

    source.pushBounds({ xMin: 0, xMax: 10, yMin: 0, yMax: 10 });
    jest.advanceTimersByTime(300);
    expect(onViewport).toHaveBeenCalled();
    expect(onRelayout).not.toHaveBeenCalled();
    view.destroy();
  });
});

it('keeps hidden series hidden as their legend entry is clicked', async () => {
  const { view } = await createView();
  const events: PlotLegendClickEvent[] = [];
  view.addEventListener('legendclick', event => events.push(event));
  view.setHiddenSeries(['a']);
  await animationFrame();
  click(...legendEntry(view, 1));
  expect(events[0].hiddenSeries).toEqual(['a']);
  expect(view.getHiddenSeries()).toEqual(['a', 'b']);
  view.destroy();
});
