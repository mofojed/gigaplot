import type { SeriesDataRequest } from '../model/PlotDataSource';
import {
  seriesDataFromArrays,
  type Bounds,
  type PlotShape,
  type SeriesData,
  type SeriesDelta,
} from '../model/PlotTypes';
import type {
  PlotRenderer,
  PlotRendererFactory,
} from '../renderers/PlotRenderer';
import { RendererRegistry } from '../renderers/RendererRegistry';
import { StaticDataSource } from '../sources/StaticDataSource';
import { PlotView } from './PlotView';

const DURATION = 100;

/**
 * Lets tests push deltas, and change the data behind a source that reports
 * it incomplete, as a server side downsampled source does, so every change
 * is asked for again.
 */
class TestDataSource extends StaticDataSource {
  isComplete = true;

  push(deltas: SeriesDelta[]): void {
    this.fireDataChanged(deltas);
  }

  /** Changes the data without telling anyone, as if only zooming found it. */
  setData(data: SeriesData): void {
    this.seriesData.set('a', data);
  }

  change(data: SeriesData, resampled = false): void {
    this.setData(data);
    this.fireDataChanged([{ type: 'replace', seriesId: 'a', data }], resampled);
  }

  pushShape(shape: Partial<PlotShape>): void {
    this.fireShapeChanged({ ...this.buildShape(), ...shape });
  }

  async requestSeriesData(request: SeriesDataRequest) {
    const result = await super.requestSeriesData(request);
    return { ...result, complete: result.complete && this.isComplete };
  }
}

/** A mock renderer that keeps its data, as the real ones do. */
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
      data.set(id, {
        ...seriesData,
        x: seriesData.x.slice(0, seriesData.length),
        y: seriesData.y.slice(0, seriesData.length),
      });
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

function animationFrame(): Promise<void> {
  return new Promise(resolve => {
    requestAnimationFrame(() => resolve());
  });
}

/** Data requests are coalesced onto a timer, so tests have to let it run. */
function nextTask(): Promise<void> {
  return new Promise(resolve => {
    setTimeout(resolve, 0);
  });
}

function drawnY(renderer: PlotRenderer): number[] {
  const data = renderer.getSeriesData?.('a');
  return data == null ? [] : Array.from(data.y.subarray(0, data.length));
}

let container: HTMLDivElement;
let boundingRectSpy: jest.SpyInstance;
let now: number;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  boundingRectSpy = jest
    .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
    .mockReturnValue(new DOMRect(0, 0, 800, 600));
  now = 1000;
  jest.spyOn(performance, 'now').mockImplementation(() => now);
});

afterEach(() => {
  jest.restoreAllMocks();
  boundingRectSpy.mockRestore();
  container.remove();
});

async function createView(
  options: ConstructorParameters<typeof PlotView>[2] = {},
  isComplete = true
): Promise<{ view: PlotView; renderer: PlotRenderer; source: TestDataSource }> {
  const renderer = makeRenderer();
  const source = new TestDataSource([
    {
      id: 'a',
      name: 'A',
      type: 'scatter',
      data: seriesDataFromArrays([0, 1, 2], [0, 0, 0]),
    },
  ]);
  source.isComplete = isComplete;
  const view = new PlotView(container, source, {
    registry: makeRegistry(renderer),
    animation: { duration: DURATION },
    ...options,
  });
  const idle = new Promise<void>(resolve => {
    view.addEventListener('idle', () => resolve());
  });
  await view.initialize();
  await idle;
  await animationFrame();
  return { view, renderer, source };
}

it('moves points to updated positions over the duration', async () => {
  const { view, renderer, source } = await createView();

  source.push([
    {
      type: 'update',
      seriesId: 'a',
      offset: 1,
      data: seriesDataFromArrays([1], [10]),
    },
  ]);
  expect(renderer.applyDeltas).not.toHaveBeenCalled();
  expect(drawnY(renderer)).toEqual([0, 0, 0]);

  now += DURATION / 2;
  await animationFrame();
  expect(drawnY(renderer)).toEqual([0, 5, 0]);

  now += DURATION;
  await animationFrame();
  expect(drawnY(renderer)).toEqual([0, 10, 0]);

  // Settled, so nothing is drawn again until something changes
  const calls = (renderer.render as jest.Mock).mock.calls.length;
  await animationFrame();
  expect(renderer.render).toHaveBeenCalledTimes(calls);
  view.destroy();
});

it('applies deltas directly when animation is off, or nothing moves', async () => {
  const off = await createView({ animation: false });
  const update: SeriesDelta = {
    type: 'update',
    seriesId: 'a',
    offset: 1,
    data: seriesDataFromArrays([1], [10]),
  };
  off.source.push([update]);
  expect(off.renderer.applyDeltas).toHaveBeenCalledWith([update]);
  off.view.destroy();

  const on = await createView();
  const append: SeriesDelta = {
    type: 'append',
    seriesId: 'a',
    data: seriesDataFromArrays([3], [1]),
  };
  on.source.push([append]);
  expect(on.renderer.applyDeltas).toHaveBeenCalledWith([append]);
  on.view.destroy();
});

it('animates data asked for again because it changed, but not zooming', async () => {
  const { view, renderer, source } = await createView({}, false);
  const requestSpy = jest.spyOn(source, 'requestSeriesData');

  source.change(seriesDataFromArrays([0, 1, 2], [10, 10, 10]));
  await nextTask();
  await nextTask();
  expect(requestSpy).toHaveBeenCalledTimes(1);
  expect(renderer.applyDeltas).not.toHaveBeenCalled();
  expect(drawnY(renderer)).toEqual([0, 0, 0]);
  now += DURATION / 2;
  await animationFrame();
  expect(drawnY(renderer)).toEqual([5, 5, 5]);
  now += DURATION;
  await animationFrame();
  expect(drawnY(renderer)).toEqual([10, 10, 10]);

  // Zooming in on data that did not change is drawn as soon as it arrives
  const bounds: Bounds = { xMin: 0, xMax: 2, yMin: 9, yMax: 11 };
  source.setData(seriesDataFromArrays([0, 1, 2], [9, 9, 9]));
  view.setViewport(bounds);
  await nextTask();
  await nextTask();
  expect(requestSpy).toHaveBeenCalledTimes(2);
  expect(drawnY(renderer)).toEqual([9, 9, 9]);
  view.destroy();
});

it('draws data changed while zooming at once, since nothing lines up', async () => {
  const { view, renderer, source } = await createView({}, false);

  source.change(seriesDataFromArrays([0, 1, 2], [10, 10, 10]));
  view.setViewport({ xMin: 0, xMax: 2, yMin: 9, yMax: 11 });
  await nextTask();
  await nextTask();
  expect(drawnY(renderer)).toEqual([10, 10, 10]);
  view.destroy();
});

it('ends a running animation before applying deltas it cannot animate', async () => {
  const { view, renderer, source } = await createView();
  source.push([
    {
      type: 'update',
      seriesId: 'a',
      offset: 0,
      data: seriesDataFromArrays([0], [10]),
    },
  ]);
  now += DURATION / 2;
  await animationFrame();
  expect(drawnY(renderer)).toEqual([5, 0, 0]);

  // An area does not animate, so its deltas go straight to the renderer
  const descriptor = (await source.getShape()).series[0];
  source.pushShape({ series: [{ ...descriptor, type: 'area' }] });
  const append: SeriesDelta = {
    type: 'append',
    seriesId: 'a',
    data: seriesDataFromArrays([3], [1]),
  };
  source.push([append]);
  expect(drawnY(renderer)).toEqual([10, 0, 0]);
  expect(renderer.applyDeltas).toHaveBeenCalledWith([append]);
  view.destroy();
});

it('draws data that was only resampled at once', async () => {
  const { view, renderer, source } = await createView({}, false);

  source.change(seriesDataFromArrays([0, 1, 2], [10, 10, 10]), true);
  await nextTask();
  await nextTask();
  expect(drawnY(renderer)).toEqual([10, 10, 10]);
  view.destroy();

  // Nor are complete series' deltas animated when resampled
  const complete = await createView();
  complete.source.change(seriesDataFromArrays([0, 1, 2], [4, 4, 4]), true);
  expect(complete.renderer.applyDeltas).toHaveBeenCalled();
  complete.view.destroy();
});
