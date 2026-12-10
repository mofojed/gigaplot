import { seriesDataFromArrays, type SeriesData } from '../model/PlotTypes';
import {
  applyDeltaToTransition,
  createTransition,
  interpolateTransition,
  resolveAnimationOptions,
} from './seriesAnimation';

function columns(data: SeriesData): { x: number[]; y: number[] } {
  return {
    x: Array.from(data.x.subarray(0, data.length)),
    y: Array.from(data.y.subarray(0, data.length)),
  };
}

it('is off unless asked for, and fills in defaults', () => {
  expect(resolveAnimationOptions(undefined)).toBeUndefined();
  expect(resolveAnimationOptions(false)).toBeUndefined();
  expect(resolveAnimationOptions({ duration: 0 })).toBeUndefined();
  expect(resolveAnimationOptions({ duration: 50 })).toEqual({
    duration: 50,
    maxPoints: 100_000,
  });
});

it('moves updated points from where they were drawn', () => {
  const displayed = seriesDataFromArrays([0, 1, 2], [0, 0, 0]);
  const transition = createTransition(displayed, displayed);
  applyDeltaToTransition(transition, {
    type: 'update',
    seriesId: 'a',
    offset: 1,
    data: seriesDataFromArrays([1], [10]),
  });

  expect(columns(transition.from).y).toEqual([0, 0, 0]);
  expect(columns(transition.to).y).toEqual([0, 10, 0]);
  const frame = interpolateTransition(
    transition,
    0.5,
    seriesDataFromArrays([0, 0, 0], [0, 0, 0])
  );
  expect(columns(frame).y).toEqual([0, 5, 0]);
  // The source's data is never written to
  expect(columns(displayed).y).toEqual([0, 0, 0]);
});

it('keeps a rolling window still, with new points appearing in place', () => {
  const displayed = seriesDataFromArrays([0, 1, 2], [5, 6, 7]);
  const transition = createTransition(displayed, displayed);
  applyDeltaToTransition(transition, {
    type: 'trimStart',
    seriesId: 'a',
    count: 1,
  });
  applyDeltaToTransition(transition, {
    type: 'append',
    seriesId: 'a',
    data: seriesDataFromArrays([3], [8]),
  });

  expect(columns(transition.from)).toEqual(columns(transition.to));
  expect(columns(transition.to)).toEqual({ x: [1, 2, 3], y: [6, 7, 8] });
});

it('pairs a replacement by index, dropping or adding points at the end', () => {
  const displayed = seriesDataFromArrays([0, 1, 2], [0, 0, 0]);

  const shorter = createTransition(displayed, displayed);
  applyDeltaToTransition(shorter, {
    type: 'replace',
    seriesId: 'a',
    data: seriesDataFromArrays([0, 1], [4, 4]),
  });
  expect(columns(shorter.from)).toEqual({ x: [0, 1], y: [0, 0] });

  const longer = createTransition(
    displayed,
    seriesDataFromArrays([0, 1, 2, 3], [4, 4, 4, 9])
  );
  expect(columns(longer.from)).toEqual({ x: [0, 1, 2, 3], y: [0, 0, 0, 9] });
});

it('jumps points that start or end in a gap', () => {
  const transition = createTransition(
    seriesDataFromArrays([0, 1], [Number.NaN, 0]),
    seriesDataFromArrays([0, 1], [10, Number.NaN])
  );
  const frame = interpolateTransition(
    transition,
    0.5,
    seriesDataFromArrays([0, 0], [0, 0])
  );
  expect(columns(frame).y).toEqual([10, Number.NaN]);
});
