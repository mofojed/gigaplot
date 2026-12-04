import { createRegionGeometry } from '../model/regionGeometry';
import {
  getRegionEdges,
  getRegionTriangles,
  isRegionOutlineVisible,
} from './regionTriangles';

/** Twice the area of every triangle, which matches the polygons they fill. */
function triangleArea(geometry: ReturnType<typeof createRegionGeometry>) {
  const { indices, vertices } = getRegionTriangles(geometry);
  const floats = new Float32Array(vertices);
  let area = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = [indices[i], indices[i + 1], indices[i + 2]];
    area += Math.abs(
      (floats[b * 3] - floats[a * 3]) *
        (floats[c * 3 + 1] - floats[a * 3 + 1]) -
        (floats[c * 3] - floats[a * 3]) *
          (floats[b * 3 + 1] - floats[a * 3 + 1])
    );
  }
  return area / 2;
}

const square = (x: number, size = 1): number[][] => [
  [x, 0],
  [x + size, 0],
  [x + size, size],
  [x, size],
];

it('fills a polygon with a hole, and every region, without overlap', () => {
  const geometry = createRegionGeometry([
    // An L, which a fan would fill wrongly
    [
      [
        [
          [0, 0],
          [3, 0],
          [3, 1],
          [1, 1],
          [1, 3],
          [0, 3],
        ],
      ],
    ],
    [[square(10, 4), square(11, 2)]],
  ]);

  expect(triangleArea(geometry)).toBeCloseTo(5 + 12);
  // Each vertex knows its region
  const regions = new Uint32Array(getRegionTriangles(geometry).vertices);
  expect(regions[2]).toBe(0);
  expect(regions[6 * 3 + 2]).toBe(1);
});

it('outlines a border two regions share once, when asked to', () => {
  const geometry = createRegionGeometry([[[square(0)]], [[square(1)]]]);

  // Eight edges, less the one shared, which runs either way round
  expect(getRegionEdges(geometry, true).count).toBe(7);
  expect(getRegionEdges(geometry, false).count).toBe(8);
});

it('does not outline cells of merged regions', () => {
  const geometry = {
    ...createRegionGeometry([[[square(0)]], [[square(5)]]]),
    merged: Uint8Array.from([0, 1]),
  };

  expect(getRegionEdges(geometry, false).count).toBe(4);
});

it('only outlines regions that average enough pixels across', () => {
  // Ten unit squares in a row, ten units wide and one tall
  const geometry = createRegionGeometry(
    Array.from({ length: 10 }, (_unused, i) => [[square(i)]])
  );
  const viewport = { xMin: 0, xMax: 10, yMin: 0, yMax: 1 };

  // Each square drawn 10 pixels across, then 2
  expect(isRegionOutlineVisible(geometry, viewport, 100, 10, 5)).toBe(true);
  expect(isRegionOutlineVisible(geometry, viewport, 20, 2, 5)).toBe(false);
});
