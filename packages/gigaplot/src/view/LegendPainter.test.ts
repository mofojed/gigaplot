import type { PlotShape } from '../model/PlotTypes';
import { defaultPlotTheme } from '../theme/PlotTheme';
import { LegendPainter } from './LegendPainter';

const LINE = { id: 'l', name: 'Line', type: 'line' } as const;
const MAP = {
  id: 'm',
  name: 'Rate',
  type: 'choropleth',
  valueRange: { min: 0, max: 100 },
} as const;

function makePainter(): LegendPainter {
  return new LegendPainter(document.createElement('canvas'));
}

it('shows a choropleth in a color bar rather than the legend', () => {
  const painter = makePainter();
  const shape: PlotShape = { series: [LINE, MAP] };

  expect(painter.measureWidth(shape, defaultPlotTheme)).toBe(
    painter.measureWidth({ series: [LINE] }, defaultPlotTheme)
  );
  expect(painter.measureWidth({ series: [MAP] }, defaultPlotTheme)).toBe(0);
  const width = painter.measureColorBarWidth(shape, defaultPlotTheme, 400);
  expect(width).toBeGreaterThan(defaultPlotTheme.colorBarWidth);
  // Rounded up, so a label changing width while ticking rarely moves the plot
  expect(width % 8).toBe(0);
});

it('leaves out color bars a choropleth turns off', () => {
  const painter = makePainter();

  expect(
    painter.measureColorBarWidth(
      { series: [{ ...MAP, style: { colorBar: false } }] },
      defaultPlotTheme,
      400
    )
  ).toBe(0);
  expect(
    painter.measureColorBarWidth({ series: [LINE] }, defaultPlotTheme, 400)
  ).toBe(0);
});
