import type { AxisValueFormatter, PlotShape } from '../model/PlotTypes';
import type { Projection3D } from '../scale/projection3d';
import { formatValue } from '../scale/ticks';
import type { PlotTheme } from '../theme/PlotTheme';
import type { PlotArea } from './AxisPainter';
import type { Plot3DHoverPoint } from './hover3d';
import { paintTooltipBox } from './tooltipBox';

export interface Hover3DPaintInput {
  width: number;
  height: number;
  area: PlotArea;
  projection: Projection3D;
  shape: PlotShape;
  theme: PlotTheme;
  hover: Plot3DHoverPoint | undefined;
  /** Draws a marker on the point and a box listing its values. */
  isVisible: boolean;
}

/**
 * Draws the hovered point of a 3D plot: a marker over it and a box beside it
 * with the series name and the point's x, y, and z. Drawn on its own canvas
 * above the data, so moving the cursor never redraws the data.
 */
export class Hover3DPainter {
  private context: CanvasRenderingContext2D | null = null;

  constructor(private canvas: HTMLCanvasElement) {
    this.context = canvas.getContext('2d');
  }

  resize(width: number, height: number, devicePixelRatio: number): void {
    const { context } = this;
    if (context == null) {
      return;
    }
    this.canvas.width = Math.max(1, Math.round(width * devicePixelRatio));
    this.canvas.height = Math.max(1, Math.round(height * devicePixelRatio));
    context.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
  }

  paint({
    width,
    height,
    area,
    projection,
    shape,
    theme,
    hover,
    isVisible,
  }: Hover3DPaintInput): void {
    const { context } = this;
    if (context == null) {
      return;
    }
    context.clearRect(0, 0, width, height);
    if (hover == null || !isVisible) {
      return;
    }
    const x = area.left + hover.screenX;
    const y = area.top + hover.screenY;

    context.lineWidth = theme.hoverGuideWidth;
    context.strokeStyle = theme.plotBackgroundColor;
    context.fillStyle = hover.color;
    context.beginPath();
    context.arc(
      x,
      y,
      Math.max(theme.hoverMarkerSize, hover.size) / 2,
      0,
      Math.PI * 2
    );
    context.fill();
    context.stroke();

    // Values are shown to about a pixel's worth of the box's edge
    const pixels = Math.max(1, Math.min(area.width, area.height));
    const { bounds } = projection;
    const format = (
      formatter: AxisValueFormatter | undefined,
      value: number,
      span: number
    ): string => (formatter ?? formatValue)(value, span / pixels);
    const rows: [string, string][] = [
      [
        shape.xAxisLabel || 'x',
        format(shape.xAxisFormatter, hover.x, bounds.xMax - bounds.xMin),
      ],
      [
        shape.yAxisLabel || 'y',
        format(shape.yAxisFormatter, hover.y, bounds.yMax - bounds.yMin),
      ],
      [
        shape.zAxisLabel || 'z',
        format(shape.zAxisFormatter, hover.z, bounds.zMax - bounds.zMin),
      ],
    ];

    paintTooltipBox(context, {
      width,
      height,
      x,
      y,
      theme,
      title: hover.name,
      color: hover.color,
      rows,
    });
  }
}

export default Hover3DPainter;
