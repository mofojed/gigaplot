import type { SeriesDataRequest } from '../model/PlotDataSource';
import { choroplethSeriesData, type SeriesData } from '../model/PlotTypes';
import {
  createRegionGeometry,
  getRegionCount,
  type RegionGeometry,
} from '../model/regionGeometry';
import { createMercatorScale } from '../scale/continuousScales';
import {
  CHOROPLETH_MAX_WHOLE_REGIONS,
  choroplethDownsampler,
} from './choroplethDownsampler';

/** A `size` by `size` grid of unit squares, row by row from the bottom. */
function createGrid(size: number, cell = 1): RegionGeometry {
  const regions = [];
  for (let row = 0; row < size; row += 1) {
    for (let column = 0; column < size; column += 1) {
      const x = column * cell;
      const y = row * cell;
      regions.push([
        [
          [
            [x, y],
            [x + cell, y],
            [x + cell, y + cell],
            [x, y + cell],
          ],
        ],
      ]);
    }
  }
  return createRegionGeometry(regions);
}

function request(
  viewport: SeriesDataRequest['viewport'],
  pixels: number,
  extra: Partial<SeriesDataRequest> = {}
): SeriesDataRequest {
  return {
    seriesId: 'a',
    viewport,
    pixelSize: { width: pixels, height: pixels },
    style: {},
    ...extra,
  };
}

function sumCounts(data: SeriesData): number {
  const { counts } = data.geometry ?? {};
  let sum = 0;
  for (let i = 0; i < data.length; i += 1) {
    sum += counts?.[i] ?? 1;
  }
  return sum;
}

// Past CHOROPLETH_MAX_WHOLE_REGIONS, so it is always reduced
const SIZE = 240;
const geometry = createGrid(SIZE);
const values = Array.from({ length: SIZE * SIZE }, (_unused, i) => i % SIZE);
const input = choroplethSeriesData(geometry, values);
const WHOLE = { xMin: 0, xMax: SIZE, yMin: 0, yMax: SIZE };

it('returns small series whole', () => {
  const small = choroplethSeriesData(createGrid(10), []);

  expect(choroplethDownsampler(small, request(WHOLE, 4))).toBe(small);
});

it('merges regions too small to see into cells, keeping every one', () => {
  expect(SIZE * SIZE).toBeGreaterThan(CHOROPLETH_MAX_WHOLE_REGIONS);
  const result = choroplethDownsampler(input, request(WHOLE, 60));

  expect(result).not.toBe(input);
  // Four squares to a pixel, so about a cell per pixel
  expect(result.length).toBeLessThan(60 * 60 * 1.5);
  expect(sumCounts(result)).toBe(SIZE * SIZE);
  // Each column of squares has its own value, and cells average them
  const { value } = result;
  for (let i = 0; i < result.length; i += 1) {
    expect(value?.[i]).toBeGreaterThanOrEqual(0);
    expect(value?.[i]).toBeLessThanOrEqual(SIZE - 1);
  }
});

it('weights the value of a cell by the areas of its regions', () => {
  // A big region beside tiny ones, all in one cell
  const mixed = createRegionGeometry([
    [
      [
        [
          [0, 0],
          [1, 0],
          [1, 1],
          [0, 1],
        ],
      ],
    ],
    ...Array.from({ length: CHOROPLETH_MAX_WHOLE_REGIONS }, () => [
      [
        [
          [0.5, 0.5],
          [0.5001, 0.5],
          [0.5001, 0.5001],
        ],
      ],
    ]),
    // Stretches the extent, so the first regions are far below a pixel
    [
      [
        [
          [0, 0],
          [1e6, 0],
          [1e6, 1e6],
        ],
      ],
    ],
  ]);
  const count = getRegionCount(mixed);
  const data = choroplethSeriesData(
    mixed,
    Array.from({ length: count }, (_unused, i) => (i === 0 ? 10 : 0))
  );
  const result = choroplethDownsampler(
    data,
    request({ xMin: 0, xMax: 1e6, yMin: 0, yMax: 1e6 }, 100)
  );
  const cell = Array.from(result.geometry?.counts ?? []).findIndex(
    each => each > 1
  );

  expect(cell).toBeGreaterThanOrEqual(0);
  expect(result.value?.[cell]).toBeCloseTo(10, 2);
});

it('returns the same outlines while only the values change', () => {
  const first = choroplethDownsampler(input, request(WHOLE, 60));
  const changed = choroplethSeriesData(
    geometry,
    values.map(value => value + 1000)
  );
  const second = choroplethDownsampler(changed, request(WHOLE, 60));

  expect(second.geometry).toBe(first.geometry);
  expect(second.value?.[0]).toBeGreaterThanOrEqual(1000);
});

it('returns the regions near the viewport once zoomed in', () => {
  const viewport = { xMin: 100, xMax: 120, yMin: 100, yMax: 120 };
  const result = choroplethDownsampler(input, request(viewport, 400));

  expect(result.geometry?.counts).toBeUndefined();
  expect(result.length).toBeLessThan(SIZE * SIZE);
  // Every square in view is there, at full detail
  const names = new Set<string>();
  const { x, y } = result;
  for (let i = 0; i < result.length; i += 1) {
    names.add(`${x[i]},${y[i]}`);
  }
  for (let column = 100; column < 120; column += 1) {
    for (let row = 100; row < 120; row += 1) {
      expect(names.has(`${column + 0.5},${row + 0.5}`)).toBe(true);
    }
  }
  // Panning a little keeps the same window
  const panned = choroplethDownsampler(
    input,
    request({ xMin: 101, xMax: 121, yMin: 100, yMax: 120 }, 400)
  );
  expect(panned.geometry).toBe(result.geometry);
  // As does zooming in a little, within the same level of detail
  const zoomed = choroplethDownsampler(
    input,
    request({ xMin: 102, xMax: 118, yMin: 102, yMax: 118 }, 400 * 0.8)
  );
  expect(zoomed.geometry).toBe(result.geometry);
});

it('snaps outlines in the scales they are drawn on', () => {
  const lat = createGrid(SIZE, 0.25);
  const data = choroplethSeriesData(lat, values);
  const mercator = createMercatorScale();
  const result = choroplethDownsampler(
    data,
    request({ xMin: 0, xMax: 60, yMin: 0, yMax: 60 }, 60, { yScale: mercator })
  );

  expect(sumCounts(result)).toBe(SIZE * SIZE);
  // Returned in data units, as latitudes
  const { coordinates } = result.geometry as RegionGeometry;
  let yMax = -Infinity;
  for (let i = 1; i < coordinates.length; i += 2) {
    yMax = Math.max(yMax, coordinates[i]);
  }
  expect(yMax).toBeGreaterThan(59);
  expect(yMax).toBeLessThan(61);
});
