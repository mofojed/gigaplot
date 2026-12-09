import type { PlotTheme } from '../theme/PlotTheme';
import {
  fillSankeyNode,
  traceSankeyLink,
  type DrawnSankey,
} from './SankeyPainter';
import { paintTooltipBox } from './tooltipBox';

/** The node of a Sankey diagram under the cursor. */
export interface SankeyNodeHover {
  kind: 'node';
  seriesId: string;
  /** The name of the series the node is part of. */
  seriesName: string;
  label: string;
  /** Total flowing into the node. */
  valueIn: number;
  /** Total flowing out of the node. */
  valueOut: number;
  color: string;
  /** Index of the node in its diagram, as laid out. */
  index: number;
}

/** The link of a Sankey diagram under the cursor. */
export interface SankeyLinkHover {
  kind: 'link';
  seriesId: string;
  /** The name of the series the link is part of. */
  seriesName: string;
  /** The name of the node it flows from. */
  source: string;
  /** The name of the node it flows to. */
  target: string;
  value: number;
  /** The color of the node it flows from, which it is drawn in. */
  color: string;
  /** Index of the link in its diagram, as laid out. */
  index: number;
}

/** The node or link of a Sankey diagram under the cursor. */
export type SankeyHover = SankeyNodeHover | SankeyLinkHover;

export interface SankeyHoverPaintInput {
  width: number;
  height: number;
  diagrams: readonly DrawnSankey[];
  theme: PlotTheme;
  hover: SankeyHover | undefined;
  /** The cursor, in pixels from the container, which the box is drawn beside. */
  pointer: { x: number; y: number } | undefined;
  /** Highlights the node or link and lists its values. */
  isVisible: boolean;
}

/** True if two hovers name the same node or link with the same values. */
export function sankeyHoversEqual(
  a: SankeyHover | undefined,
  b: SankeyHover | undefined
): boolean {
  if (a === b) {
    return true;
  }
  if (
    a == null ||
    b == null ||
    a.kind !== b.kind ||
    a.seriesId !== b.seriesId ||
    a.color !== b.color
  ) {
    return false;
  }
  if (a.kind === 'node' && b.kind === 'node') {
    return (
      a.label === b.label &&
      a.valueIn === b.valueIn &&
      a.valueOut === b.valueOut
    );
  }
  if (a.kind === 'link' && b.kind === 'link') {
    return (
      a.source === b.source && a.target === b.target && a.value === b.value
    );
  }
  return false;
}

/**
 * Draws the hovered node or link of a Sankey diagram: a node outlined with
 * every link through it brought out, or a link brought out, and a box
 * beside the cursor with its values. Drawn on its own canvas above the
 * data, so moving the cursor never redraws the diagram.
 */
export class SankeyHoverPainter {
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
    diagrams,
    theme,
    hover,
    pointer,
    isVisible,
  }: SankeyHoverPaintInput): void {
    const { context } = this;
    if (context == null) {
      return;
    }
    context.clearRect(0, 0, width, height);
    if (hover == null || pointer == null || !isVisible) {
      return;
    }
    const diagram = diagrams.find(each => each.seriesId === hover.seriesId);
    if (diagram == null) {
      return;
    }
    const { layout, colors, formatValue } = diagram;
    const linkIndexes =
      hover.kind === 'link'
        ? [hover.index]
        : [
            ...(layout.nodes[hover.index]?.linksIn ?? []),
            ...(layout.nodes[hover.index]?.linksOut ?? []),
          ];
    context.globalAlpha = Math.min(
      1,
      Math.max(0, theme.sankeyHoverLinkOpacity)
    );
    linkIndexes.forEach(index => {
      const link = layout.links[index];
      if (link != null) {
        context.beginPath();
        traceSankeyLink(context, link);
        context.fillStyle = colors[link.source];
        context.fill();
      }
    });
    context.globalAlpha = 1;

    if (hover.kind === 'node') {
      const node = layout.nodes[hover.index];
      if (node == null) {
        return;
      }
      context.fillStyle = colors[hover.index];
      fillSankeyNode(context, node);
      const inset = theme.sankeyHoverBorderWidth / 2;
      context.strokeStyle = theme.tooltipTextColor;
      context.lineWidth = theme.sankeyHoverBorderWidth;
      context.setLineDash([]);
      context.strokeRect(
        node.x0 - inset,
        node.y0 - inset,
        node.x1 - node.x0 + inset * 2,
        Math.max(1, node.y1 - node.y0) + inset * 2
      );
    }

    const rows: [string, string][] =
      hover.kind === 'node'
        ? [
            ...(hover.valueIn > 0
              ? [['incoming', formatValue(hover.valueIn)] as [string, string]]
              : []),
            ...(hover.valueOut > 0
              ? [['outgoing', formatValue(hover.valueOut)] as [string, string]]
              : []),
          ]
        : [[hover.seriesName || 'value', formatValue(hover.value)]];
    paintTooltipBox(context, {
      width,
      height,
      x: pointer.x,
      y: pointer.y,
      theme,
      title:
        hover.kind === 'node'
          ? hover.label
          : `${hover.source} \u2192 ${hover.target}`,
      color: hover.color,
      rows,
    });
  }
}

export default SankeyHoverPainter;
