import type {
  PlotRenderer,
  PlotRendererFactory,
} from '../renderers/PlotRenderer';
import { RendererRegistry } from '../renderers/RendererRegistry';
import { createRegionGeometry } from '../model/regionGeometry';
import type { Bounds, SeriesData } from '../model/PlotTypes';
import { ChoroplethDataSource } from '../sources/ChoroplethDataSource';
import { PlotView } from './PlotView';

function makeRenderer(): PlotRenderer {
  return {
    name: 'mock',
    capabilities: {
      seriesTypes: ['choropleth'],
      incrementalUpdates: true,
    },
    initialize: jest.fn(async () => undefined),
    setShape: jest.fn(),
    setSeriesData: jest.fn(),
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

/** A row of `count` unit squares along x. */
function squares(count: number, size = 1) {
  return createRegionGeometry(
    Array.from({ length: count }, (_unused, i) => [
      [
        [
          [i * size, 0],
          [(i + 1) * size, 0],
          [(i + 1) * size, size],
          [i * size, size],
        ],
      ],
    ])
  );
}

function nextFrame(): Promise<void> {
  return new Promise(resolve => {
    setTimeout(resolve, 0);
  });
}

/** Plot units per pixel of the viewport on each axis. */
function getPerPixel(view: PlotView): { x: number; y: number } {
  const viewport = view.getViewport();
  const area = view.getPlotArea();
  return {
    x: (viewport.xMax - viewport.xMin) / area.width,
    y: (viewport.yMax - viewport.yMin) / area.height,
  };
}

function contains(outer: Bounds, inner: Bounds): boolean {
  return (
    outer.xMin <= inner.xMin &&
    outer.xMax >= inner.xMax &&
    outer.yMin <= inner.yMin &&
    outer.yMax >= inner.yMax
  );
}

let container: HTMLDivElement;
let boundingRectSpy: jest.SpyInstance;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  boundingRectSpy = jest
    .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
    .mockReturnValue(new DOMRect(0, 0, 800, 600));
});

afterEach(() => {
  boundingRectSpy.mockRestore();
  container.remove();
});

describe('aspect ratio', () => {
  it('fits home to the data with units the same size on both axes', async () => {
    // Ten times wider than tall, in a plot that is not
    const source = new ChoroplethDataSource([
      { id: 'a', name: 'A', geometry: squares(10), values: [1] },
    ]);
    const view = new PlotView(container, source, {
      registry: makeRegistry(makeRenderer()),
    });
    await view.initialize();

    const perPixel = getPerPixel(view);
    expect(perPixel.y).toBeCloseTo(perPixel.x, 9);
    expect(
      contains(view.getViewport(), { xMin: 0, xMax: 10, yMin: 0, yMax: 1 })
    ).toBe(true);
    view.destroy();
  });

  it('widens a viewport set to another shape, and keeps the zoom through a resize', async () => {
    const source = new ChoroplethDataSource([
      { id: 'a', name: 'A', geometry: squares(10), values: [1] },
    ]);
    const view = new PlotView(container, source, {
      registry: makeRegistry(makeRenderer()),
    });
    await view.initialize();

    view.setViewport({ xMin: 2, xMax: 3, yMin: 0, yMax: 0.1 });
    let perPixel = getPerPixel(view);
    expect(perPixel.y).toBeCloseTo(perPixel.x, 9);
    expect(
      contains(view.getViewport(), { xMin: 2, xMax: 3, yMin: 0, yMax: 0.1 })
    ).toBe(true);

    const zoom = perPixel.x;
    const center = (view.getViewport().xMin + view.getViewport().xMax) / 2;
    view.setSize(400, 700);
    perPixel = getPerPixel(view);
    // A map shows more or less of itself around the same middle
    expect(perPixel.x).toBeCloseTo(zoom, 9);
    expect(perPixel.y).toBeCloseTo(zoom, 9);
    expect((view.getViewport().xMin + view.getViewport().xMax) / 2).toBeCloseTo(
      center,
      9
    );
    view.destroy();
  });

  it('leaves the axes independent without one', async () => {
    const source = new ChoroplethDataSource(
      [{ id: 'a', name: 'A', geometry: squares(10), values: [1] }],
      { aspectRatio: undefined }
    );
    const view = new PlotView(container, source, {
      registry: makeRegistry(makeRenderer()),
    });
    await view.initialize();

    const perPixel = getPerPixel(view);
    expect(perPixel.y).not.toBeCloseTo(perPixel.x, 3);
    view.destroy();
  });
});

it('asks for new regions again, to downsample them, rather than drawing them whole', async () => {
  const renderer = makeRenderer();
  const source = new ChoroplethDataSource([
    { id: 'a', name: 'A', geometry: squares(2), values: [1, 2] },
  ]);
  const view = new PlotView(container, source, {
    registry: makeRegistry(renderer),
  });
  await view.initialize();
  await nextFrame();
  const requestSeriesData = jest.spyOn(source, 'requestSeriesData');

  source.setGeometry('a', squares(3), [1, 2, 3]);
  await nextFrame();

  expect(renderer.applyDeltas).not.toHaveBeenCalled();
  expect(requestSeriesData).toHaveBeenCalled();
  await requestSeriesData.mock.results[0].value;
  const calls = (renderer.setSeriesData as jest.Mock).mock.calls;
  expect((calls[calls.length - 1][1] as SeriesData).length).toBe(3);

  // Values of regions held whole are applied in place
  source.setValues('a', [5], 1);
  expect(renderer.applyDeltas).toHaveBeenCalledWith([
    expect.objectContaining({ type: 'update', seriesId: 'a', offset: 1 }),
  ]);
  view.destroy();
});
