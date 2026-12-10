import { pieSeriesData } from '../model/PlotTypes';
import {
  findPieSlice,
  fitsInSlice,
  formatPiePercent,
  formatPieValue,
  getPieGeometry,
  getSliceTextPosition,
  layoutPie,
  tweenPieLayout,
} from './pieLayout';

const geometry = getPieGeometry(
  { left: 0, top: 0, width: 200, height: 200 },
  0
);

describe('layoutPie', () => {
  it('sums rows sharing a label and sorts slices largest first', () => {
    const { slices, total } = layoutPie(
      pieSeriesData(['a', 'b', 'a', 'c'], [1, 3, 1, 4])
    );
    expect(total).toBe(9);
    expect(slices.map(slice => [slice.label, slice.value])).toEqual([
      ['c', 4],
      ['b', 3],
      ['a', 2],
    ]);
    expect(slices[0].fraction).toBeCloseTo(4 / 9);
  });

  it('keeps the data order when not sorting', () => {
    const { slices } = layoutPie(pieSeriesData(['a', 'b', 'c'], [1, 3, 2]), {
      sort: false,
    });
    expect(slices.map(slice => slice.label)).toEqual(['a', 'b', 'c']);
  });

  it('leaves out values that are not positive', () => {
    const { slices, total } = layoutPie(
      pieSeriesData(['a', 'b', 'c', 'd'], [2, -1, 0, Number.NaN])
    );
    expect(total).toBe(2);
    expect(slices.map(slice => slice.label)).toEqual(['a']);
  });

  it('starts at 12 o clock and goes clockwise by default', () => {
    const { slices } = layoutPie(pieSeriesData(['a', 'b'], [1, 3]));
    expect(slices[0].label).toBe('b');
    expect(slices[0].startAngle).toBeCloseTo(-Math.PI / 2);
    expect(slices[0].endAngle).toBeCloseTo(Math.PI);
    expect(slices[1].startAngle).toBeCloseTo(Math.PI);
    expect(slices[1].endAngle).toBeCloseTo((3 * Math.PI) / 2);
  });

  it('goes counterclockwise from a rotated start', () => {
    const { slices } = layoutPie(pieSeriesData(['a', 'b'], [1, 1]), {
      direction: 'counterclockwise',
      rotation: 90,
    });
    // The first slice ends at 3 o'clock and runs back up to 12
    expect(slices[0].startAngle).toBeCloseTo(-Math.PI);
    expect(slices[0].endAngle).toBeCloseTo(0);
  });
});

describe('findPieSlice', () => {
  const { slices } = layoutPie(pieSeriesData(['big', 'small'], [3, 1]));

  it('finds the slice under a point', () => {
    // The big slice covers 12 o'clock round to 9, the small one 9 to 12
    expect(findPieSlice(slices, geometry, 150, 100)).toBe(0);
    expect(findPieSlice(slices, geometry, 100, 150)).toBe(0);
    expect(findPieSlice(slices, geometry, 60, 60)).toBe(1);
  });

  it('finds nothing outside the pie or in its hole', () => {
    expect(findPieSlice(slices, geometry, 199, 199)).toBe(-1);
    const donut = getPieGeometry(
      { left: 0, top: 0, width: 200, height: 200 },
      0,
      0.5
    );
    expect(findPieSlice(slices, donut, 110, 100)).toBe(-1);
    expect(findPieSlice(slices, donut, 175, 100)).toBe(0);
  });

  it('finds a slice that is the whole pie anywhere in it', () => {
    const whole = layoutPie(pieSeriesData(['only'], [5])).slices;
    expect(findPieSlice(whole, geometry, 100, 30)).toBe(0);
    expect(findPieSlice(whole, geometry, 30, 100)).toBe(0);
  });
});

describe('slice text', () => {
  it('fits text in a wide slice but not a thin one', () => {
    const { slices } = layoutPie(pieSeriesData(['wide', 'thin'], [99, 1]));
    const wide = getSliceTextPosition(slices[0], geometry);
    expect(fitsInSlice(slices[0], geometry, wide.x, wide.y, 30, 12)).toBe(true);
    const thin = getSliceTextPosition(slices[1], geometry);
    expect(fitsInSlice(slices[1], geometry, thin.x, thin.y, 30, 12)).toBe(
      false
    );
  });

  it('centers the text of a whole pie', () => {
    const { slices } = layoutPie(pieSeriesData(['only'], [1]));
    expect(getSliceTextPosition(slices[0], geometry)).toEqual({
      x: 100,
      y: 100,
    });
  });

  it('formats percents and values', () => {
    expect(formatPiePercent(1)).toBe('100%');
    expect(formatPiePercent(0.37456)).toBe('37.5%');
    expect(formatPiePercent(0.041666)).toBe('4.17%');
    expect(formatPieValue(42, 100)).toBe('42');
    expect(formatPieValue(0.123456, 1)).toBe('0.123');
    expect(formatPieValue(1234.5678, 10_000)).toBe('1235');
  });
});

it('tweens slices by label, keeping the pie whole as they change order', () => {
  const from = layoutPie(pieSeriesData(['a', 'b'], [1, 1]), { sort: false });
  const to = layoutPie(pieSeriesData(['a', 'c'], [3, 1]), { sort: false });
  const half = tweenPieLayout(from, to, 0.5);

  // b shrinks where it was, and c grows where it ends up, after b
  expect(half.slices.map(slice => slice.label)).toEqual(['a', 'b', 'c']);
  const [a, b, c] = half.slices;
  expect(a.fraction).toBeCloseTo((0.5 + 0.75) / 2);
  expect(b.endAngle - b.startAngle).toBeCloseTo((Math.PI * 2 * 0.5) / 2);
  expect(c.endAngle - c.startAngle).toBeCloseTo((Math.PI * 2 * 0.25) / 2);
  expect(c.endAngle - a.startAngle).toBeCloseTo(Math.PI * 2);

  const end = tweenPieLayout(from, to, 1).slices.filter(
    slice => slice.fraction > 0
  );
  expect(end.map(slice => slice.label)).toEqual(['a', 'c']);
  end.forEach((slice, i) => {
    expect(slice.startAngle).toBeCloseTo(to.slices[i].startAngle);
    expect(slice.endAngle).toBeCloseTo(to.slices[i].endAngle);
  });
});
