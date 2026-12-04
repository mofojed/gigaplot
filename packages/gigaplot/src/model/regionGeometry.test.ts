import {
  createRegionGeometry,
  findRegionAt,
  getRegionAreas,
  getRegionBounds,
  getRegionCount,
  getRegionGeometryBounds,
  getRegionLabelPoints,
  regionGeometryFromGeoJSON,
  unwrapLongitudeRing,
  type RegionPolygon,
} from './regionGeometry';
import { choroplethSeriesData, getSeriesBounds } from './PlotTypes';

/** A square from `x`, `y` to `x + size`, `y + size`, closed as GeoJSON is. */
function square(x: number, y: number, size = 1): RegionPolygon[number] {
  return [
    [x, y],
    [x + size, y],
    [x + size, y + size],
    [x, y + size],
    [x, y],
  ];
}

describe('regionGeometryFromGeoJSON', () => {
  it('reads polygons, holes, and multipolygons, skipping other features', () => {
    const { geometry, ids } = regionGeometryFromGeoJSON(
      {
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            properties: { code: 'A', label: 'Alpha' },
            geometry: {
              type: 'Polygon',
              coordinates: [square(0, 0, 4), square(1, 1, 2)],
            },
          },
          {
            type: 'Feature',
            properties: { code: 'P' },
            geometry: { type: 'Point', coordinates: [0, 0] },
          },
          {
            type: 'Feature',
            properties: { code: 'B' },
            geometry: {
              type: 'MultiPolygon',
              coordinates: [[square(10, 0)], [square(12, 0)]],
            },
          },
        ],
      },
      { idKey: 'properties.code', nameKey: 'label' }
    );

    expect(ids).toEqual(['A', 'B']);
    expect(getRegionCount(geometry)).toBe(2);
    // A name falls back to the id
    expect(geometry.names).toEqual(['Alpha', 'B']);
    // Closing vertices are dropped
    expect(Array.from(geometry.ringStarts)).toEqual([0, 4, 8, 12, 16]);
    expect(Array.from(geometry.polygonStarts)).toEqual([0, 2, 3, 4]);
    expect(Array.from(geometry.regionStarts)).toEqual([0, 1, 3]);
    expect(Array.from(getRegionAreas(geometry))).toEqual([12, 2]);
    expect(getRegionGeometryBounds(geometry)).toEqual({
      xMin: 0,
      xMax: 13,
      yMin: 0,
      yMax: 4,
    });
    expect(Array.from(getRegionBounds(geometry))).toEqual([
      0, 0, 4, 4, 10, 0, 13, 1,
    ]);
  });
});

describe('getRegionLabelPoints', () => {
  it('places a region at the centroid of its largest polygon', () => {
    const geometry = createRegionGeometry([
      [[square(0, 0)], [square(10, 10, 4)]],
    ]);

    expect(Array.from(getRegionLabelPoints(geometry))).toEqual([12, 12]);
  });
});

describe('findRegionAt', () => {
  const geometry = createRegionGeometry([
    [[square(0, 0, 4), square(1, 1, 2)]],
    [[square(4, 0, 4)]],
    // Over the second, so drawn on top of it
    [[square(5, 1, 1)]],
  ]);

  it('finds the region under a point, outside its holes', () => {
    expect(findRegionAt(geometry, 0.5, 0.5)).toBe(0);
    expect(findRegionAt(geometry, 2, 2)).toBe(-1);
    expect(findRegionAt(geometry, 7, 3)).toBe(1);
    expect(findRegionAt(geometry, 20, 20)).toBe(-1);
  });

  it('picks the last of overlapping regions, among those in use', () => {
    expect(findRegionAt(geometry, 5.5, 1.5)).toBe(2);
    expect(findRegionAt(geometry, 5.5, 1.5, 2)).toBe(1);
  });
});

describe('choroplethSeriesData', () => {
  it('has a row per region, with its value and bounds of its outlines', () => {
    const geometry = createRegionGeometry([[[square(0, 0)]], [[square(2, 0)]]]);
    const data = choroplethSeriesData(geometry, [5]);

    expect(data.length).toBe(2);
    expect(Array.from(data.value)).toEqual([5, NaN]);
    expect(Array.from(data.x)).toEqual([0.5, 2.5]);
    expect(getSeriesBounds(data)).toEqual({
      xMin: 0,
      xMax: 3,
      yMin: 0,
      yMax: 1,
    });
  });
});

describe('unwrapLongitudeRing', () => {
  it('joins a ring across the antimeridian, keeping most of it in range', () => {
    const ring = unwrapLongitudeRing([
      [170, 60],
      [179, 60],
      [-179, 62],
      [-175, 64],
      [175, 65],
    ]);

    expect(ring.map(([x]) => x)).toEqual([170, 179, 181, 185, 175]);
  });

  it('closes a ring around a pole through the pole', () => {
    const ring = unwrapLongitudeRing([
      [-180, -70],
      [-60, -75],
      [60, -72],
      [180, -70],
    ]);

    expect(ring.slice(-2)).toEqual([
      [180, -90],
      [-180, -90],
    ]);
  });

  it('is applied by regionGeometryFromGeoJSON when asked', () => {
    const feature = {
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [178, 0],
            [-179, 0],
            [-179, 1],
            [178, 1],
          ],
        ],
      },
    };

    expect(
      getRegionGeometryBounds(regionGeometryFromGeoJSON([feature]).geometry)
        ?.xMin
    ).toBe(-179);
    expect(
      getRegionGeometryBounds(
        regionGeometryFromGeoJSON([feature], { unwrapLongitude: true }).geometry
      )
    ).toEqual({ xMin: 178, xMax: 181, yMin: 0, yMax: 1 });
  });
});

it('keeps the islands of a region together across the antimeridian', () => {
  const island = (x: number, size: number) => [
    [
      [x, 50],
      [x + size, 50],
      [x + size, 50 + size],
      [x, 50 + size],
    ],
  ];
  const { geometry } = regionGeometryFromGeoJSON(
    [
      {
        geometry: {
          type: 'MultiPolygon',
          coordinates: [island(-175, 4), island(178, 1)],
        },
      },
    ],
    { unwrapLongitude: true }
  );

  expect(getRegionGeometryBounds(geometry)).toEqual({
    xMin: -182,
    xMax: -171,
    yMin: 50,
    yMax: 54,
  });
});
