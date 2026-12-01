import { createCategoryFormatter, createCategoryTicks } from './categoryTicks';

const LABELS = ['Design', 'Build', 'Test', 'Launch'];

describe('createCategoryTicks', () => {
  it('labels every category while they fit', () => {
    expect(createCategoryTicks(LABELS)(-0.5, 3.5, 10)).toEqual([
      { value: 0, label: 'Design' },
      { value: 1, label: 'Build' },
      { value: 2, label: 'Test' },
      { value: 3, label: 'Launch' },
    ]);
  });

  it('labels as many categories as fit along the axis', () => {
    expect(createCategoryTicks(LABELS)(-0.5, 3.5, 2, 4)).toHaveLength(4);
    expect(createCategoryTicks(LABELS)(-0.5, 3.5, 2, 2)).toHaveLength(2);
  });

  it('labels fewer categories, evenly, once they do not fit', () => {
    const labels = (index: number) => `Row ${index}`;
    expect(
      createCategoryTicks(labels)(0, 1000, 5).map(tick => tick.label)
    ).toEqual([
      'Row 0',
      'Row 200',
      'Row 400',
      'Row 600',
      'Row 800',
      'Row 1000',
    ]);
  });

  it('places categories downward from zero when reversed', () => {
    expect(
      createCategoryTicks(LABELS, { reversed: true })(-3.5, 0.5, 10)
    ).toEqual([
      { value: -3, label: 'Launch' },
      { value: -2, label: 'Test' },
      { value: -1, label: 'Build' },
      { value: 0, label: 'Design' },
    ]);
  });
});

describe('createCategoryFormatter', () => {
  it('names the nearest category, or else shows the number', () => {
    const format = createCategoryFormatter(LABELS, { reversed: true });
    expect(format(-1.2, 0.01)).toBe('Build');
    expect(format(2, 1)).toBe('2');
  });
});
