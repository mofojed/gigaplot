import type { PlotTheme } from '../theme/PlotTheme';
import type {
  SankeyArea,
  SankeyLayout,
  SankeyLinkLayout,
  SankeyNodeLayout,
} from './sankeyLayout';

/** Space in pixels between a node and its label. */
const LABEL_GAP = 6;

/** Links are drawn at least this many pixels tall, so the thinnest still show. */
const MIN_LINK_WIDTH = 1;

/** A Sankey diagram as drawn: its nodes and links, their colors, and where it is. */
export interface DrawnSankey {
  seriesId: string;
  name: string;
  layout: SankeyLayout;
  /** The color of each node, in the order of `layout.nodes`. Links take their source's. */
  colors: string[];
  /** The area the diagram is laid out in. */
  area: SankeyArea;
  /** Formats values in tooltips. */
  formatValue: (value: number) => string;
  /** Where the diagram's name is centered, when a plot has several. */
  title?: { x: number; y: number };
}

export interface SankeyPaintInput {
  width: number;
  height: number;
  diagrams: readonly DrawnSankey[];
  theme: PlotTheme;
}

/**
 * Traces a link's band: a cubic curve from the right of its source to the
 * left of its target, both control points halfway across, as tall as its
 * value all the way along.
 */
export function traceSankeyLink(
  context: CanvasRenderingContext2D | Path2D,
  link: SankeyLinkLayout
): void {
  const { x0, y0, x1, y1 } = link;
  const half = Math.max(MIN_LINK_WIDTH, link.width) / 2;
  const middle = (x0 + x1) / 2;
  context.moveTo(x0, y0 - half);
  context.bezierCurveTo(middle, y0 - half, middle, y1 - half, x1, y1 - half);
  context.lineTo(x1, y1 + half);
  context.bezierCurveTo(middle, y1 + half, middle, y0 + half, x0, y0 + half);
  context.closePath();
}

/** Fills a node, at least a pixel tall. */
export function fillSankeyNode(
  context: CanvasRenderingContext2D,
  node: SankeyNodeLayout
): void {
  const height = Math.max(MIN_LINK_WIDTH, node.y1 - node.y0);
  const top = (node.y0 + node.y1) / 2 - height / 2;
  context.fillRect(node.x0, top, node.x1 - node.x0, height);
}

/**
 * Draws Sankey diagrams on the data layer: links in the color of the node
 * they flow from, faded so those crossing show through, then the nodes, each
 * labelled on the side toward the middle of its diagram, where labels do not
 * overlap.
 */
export class SankeyPainter {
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

  paint({ width, height, diagrams, theme }: SankeyPaintInput): void {
    const { context } = this;
    if (context == null) {
      return;
    }
    context.clearRect(0, 0, width, height);
    context.fillStyle = theme.backgroundColor;
    context.fillRect(0, 0, width, height);
    diagrams.forEach(diagram => {
      this.paintLinks(diagram, theme);
      this.paintNodes(diagram);
      this.paintLabels(diagram, theme);
      if (diagram.title != null) {
        context.fillStyle = theme.axisTitleColor;
        context.font = `${theme.axisTitleFontSize}px ${theme.fontFamily}`;
        context.textAlign = 'center';
        context.textBaseline = 'middle';
        context.fillText(diagram.name, diagram.title.x, diagram.title.y);
      }
    });
  }

  private paintLinks({ layout, colors }: DrawnSankey, theme: PlotTheme): void {
    const context = this.context as CanvasRenderingContext2D;
    context.globalAlpha = Math.min(1, Math.max(0, theme.sankeyLinkOpacity));
    layout.links.forEach(link => {
      context.beginPath();
      traceSankeyLink(context, link);
      context.fillStyle = colors[link.source];
      context.fill();
    });
    context.globalAlpha = 1;
  }

  private paintNodes({ layout, colors }: DrawnSankey): void {
    const context = this.context as CanvasRenderingContext2D;
    layout.nodes.forEach((node, i) => {
      context.fillStyle = colors[i];
      fillSankeyNode(context, node);
    });
  }

  private paintLabels({ layout, area }: DrawnSankey, theme: PlotTheme): void {
    const context = this.context as CanvasRenderingContext2D;
    context.font = `${theme.fontSize}px ${theme.fontFamily}`;
    context.fillStyle = theme.legendTextColor;
    context.textBaseline = 'middle';
    const middle = area.left + area.width / 2;
    // Each column is labelled top to bottom, skipping labels that would
    // overlap the one above
    const byColumn = new Map<number, SankeyNodeLayout[]>();
    layout.nodes.forEach(node => {
      const column = byColumn.get(node.column);
      if (column != null) {
        column.push(node);
      } else {
        byColumn.set(node.column, [node]);
      }
    });
    byColumn.forEach(nodes => {
      let bottom = Number.NEGATIVE_INFINITY;
      [...nodes]
        .sort((a, b) => a.y0 - b.y0)
        .forEach(node => {
          const y = (node.y0 + node.y1) / 2;
          if (y - theme.fontSize / 2 < bottom) {
            return;
          }
          bottom = y + theme.fontSize / 2;
          if (node.x0 < middle) {
            context.textAlign = 'left';
            context.fillText(node.label, node.x1 + LABEL_GAP, y);
          } else {
            context.textAlign = 'right';
            context.fillText(node.label, node.x0 - LABEL_GAP, y);
          }
        });
    });
  }
}

export default SankeyPainter;
