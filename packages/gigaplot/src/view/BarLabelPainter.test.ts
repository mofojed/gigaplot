import { ganttSeriesDataFromArrays, type PlotShape } from '../model/PlotTypes';
import { defaultPlotTheme } from '../theme/PlotTheme';
import { BarLabelPainter } from './BarLabelPainter';

const SHAPE: PlotShape = {
  series: [
    { id: 'g', name: 'G', type: 'gantt', style: { barLabels: true } },
    { id: 'h', name: 'H', type: 'gantt' },
  ],
  yAxisFormatter: value => `Row ${value}`,
};

const AREA = { left: 0, top: 0, width: 100, height: 100 };

function paint(yMax: number): [string, number, number][] {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d') as CanvasRenderingContext2D;
  const fillText = jest.spyOn(context, 'fillText');
  new BarLabelPainter(canvas).paint({
    width: 100,
    height: 100,
    area: AREA,
    viewport: { xMin: 0, xMax: 100, yMin: 0, yMax },
    shape: SHAPE,
    theme: defaultPlotTheme,
    // A bar ending past the right edge has no room for its label
    getSeriesData: () =>
      ganttSeriesDataFromArrays([10, 20, 30], [40, 200, 50], [1, 2, 50]),
  });
  return fillText.mock.calls.map(([text, x, y]) => [text, x, y]);
}

it('labels bars that ask for it beside their end, in view', () => {
  // Rows 20 pixels apart, from 0 at the bottom to 5 at the top
  expect(paint(5)).toEqual([
    ['Row 1', 40 + defaultPlotTheme.tickLabelPadding, 80],
  ]);
});

it('draws no labels while rows are too short for text', () => {
  expect(paint(100)).toEqual([]);
});
