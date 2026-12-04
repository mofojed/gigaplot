import { createRegionGeometry } from '../model/regionGeometry';
import type { PlotShape, SeriesDelta } from '../model/PlotTypes';
import { ChoroplethDataSource } from './ChoroplethDataSource';

const geometry = createRegionGeometry(
  [0, 1, 2].map(x => [
    [
      [
        [x, 0],
        [x + 1, 0],
        [x + 1, 1],
      ],
    ],
  ])
);

function listen(source: ChoroplethDataSource) {
  const shapes: PlotShape[] = [];
  const deltas: SeriesDelta[][] = [];
  source.addEventListener('shapechanged', ({ shape }) => shapes.push(shape));
  source.addEventListener('datachanged', ({ deltas: d }) => deltas.push(d));
  return { shapes, deltas };
}

it('describes a map, with bounds and the range of its values', async () => {
  const source = new ChoroplethDataSource([
    { id: 'a', name: 'A', geometry, values: [3, Number.NaN, 7] },
  ]);
  const shape = await source.getShape();

  expect(shape.aspectRatio).toBe(1);
  expect(shape.series[0]).toMatchObject({
    type: 'choropleth',
    valueRange: { min: 3, max: 7 },
    bounds: { xMin: 0, xMax: 3, yMin: 0, yMax: 1 },
  });
});

it('updates values in place, and the value range when it moves', () => {
  const source = new ChoroplethDataSource([
    { id: 'a', name: 'A', geometry, values: [3, 5, 7] },
  ]);
  const { shapes, deltas } = listen(source);

  source.setValues('a', [4], 1);
  expect(shapes).toHaveLength(0);
  expect(deltas[0][0]).toMatchObject({ type: 'update', offset: 1 });
  expect(
    Array.from(
      deltas[0][0].type === 'update' ? (deltas[0][0].data.value ?? []) : []
    )
  ).toEqual([4]);
  expect(Array.from(source.getValues('a'))).toEqual([3, 4, 7]);

  // Values past the last region are ignored
  source.setValues('a', [1, 2, 9], 1);
  expect(shapes[0].series[0].valueRange).toEqual({ min: 1, max: 3 });
  expect(Array.from(source.getValues('a'))).toEqual([3, 1, 2]);
});

it('replaces the regions of a series', async () => {
  const source = new ChoroplethDataSource([
    { id: 'a', name: 'A', geometry: createRegionGeometry([]) },
  ]);
  const { shapes, deltas } = listen(source);

  source.setGeometry('a', geometry, [1, 2, 3]);

  expect(shapes[0].bounds).toEqual({ xMin: 0, xMax: 3, yMin: 0, yMax: 1 });
  expect(deltas[0][0]).toMatchObject({ type: 'replace', seriesId: 'a' });
  const result = await source.requestSeriesData({
    seriesId: 'a',
    viewport: { xMin: 0, xMax: 3, yMin: 0, yMax: 1 },
    pixelSize: { width: 100, height: 100 },
    style: {},
  });
  expect(result.complete).toBe(true);
  expect(result.data.length).toBe(3);
});
