import { useEffect, useRef, useState, type CSSProperties } from 'react';
import type { PlotDataSource } from '../model/PlotDataSource';
import type { Bounds } from '../model/PlotTypes';
import type { RendererRegistry } from '../renderers/RendererRegistry';
import type { PlotScale } from '../scale/PlotScale';
import type { PlotThemeOverrides } from '../theme/PlotTheme';
import type { PlotHover, PlotTooltipOptions } from '../view/hover';
import type { PlotLegendPosition } from '../view/LegendPainter';
import type { PlotAnimationOptions } from '../view/seriesAnimation';
import {
  PlotView,
  type PlotAxisRanges,
  type PlotClick,
  type PlotRelayout,
  type PlotViewOptions,
  type PlotWheelBehavior,
} from '../view/PlotView';
import {
  listenForLegendClicks,
  type PlotLegendClickHandler,
} from './legendClicks';

export interface PlotProps {
  source: PlotDataSource;
  /** Renderer names in order of preference. Defaults to WebGPU then Canvas. */
  rendererPreference?: readonly string[];
  registry?: RendererRegistry;
  /**
   * Applied on top of the Deephaven chart CSS variables in scope, which in turn
   * fall back to `defaultPlotTheme`. Keep the object identity stable between
   * renders, since every new object re-resolves the theme.
   */
  theme?: PlotThemeOverrides;
  /** Follows page theme switches by re-reading CSS variables. Defaults to true. */
  followCssTheme?: boolean;
  /**
   * Enables wheel zoom, drag pan, shift drag box zoom, and double click
   * reset. The wheel over an axis zooms it alone. Defaults to true.
   */
  interactive?: boolean;
  /**
   * What the mouse wheel does: `zoom`, the default, or `pan`, which scrolls
   * the plot and zooms with ctrl or cmd held. See {@link PlotViewOptions}.
   */
  wheel?: PlotWheelBehavior;
  /**
   * The region to show first, in data units, in place of all of the data.
   * Only read when the plot is created.
   */
  initialViewport?: Bounds;
  /**
   * Pixelates downsampled data in place while zooming in until the more
   * detailed data fills in, and hatches regions still loading after zooming
   * out. Defaults to true.
   */
  smoothZoom?: boolean;
  /**
   * What to draw while hovering. Line series snap to the cursor's x; scatter
   * series need the cursor over a point. `true` or omitted draws a tooltip
   * box and markers, `false` draws nothing, and an object changes only the
   * parts it sets. Changing it does not recreate the plot.
   */
  tooltip?: boolean | PlotTooltipOptions;
  /**
   * Where to draw the legend: `overlay` across the top of the plot area, or
   * `right` beside it. Defaults to `overlay`. Changing it does not recreate
   * the plot.
   */
  legendPosition?: PlotLegendPosition;
  /**
   * The x axis' scale, in place of the source's, such as a business calendar
   * that removes nights and weekends, or `linearScale` to show them. Keep the
   * identity stable: a new scale reloads the plot's data.
   */
  xScale?: PlotScale;
  /** The y axis' scale, in place of the source's, such as a log scale. */
  yScale?: PlotScale;
  /**
   * Keeps a unit along y this many times the screen size of a unit along x,
   * in place of the source's, such as 1 for a map. Changing it recreates the
   * plot.
   */
  aspectRatio?: number;
  /**
   * Moves series to their new positions, sizes, and colors when the source's
   * data changes. `true` animates with the defaults, and an
   * object changes only the parts it sets. Defaults to false. Changing it
   * does not recreate the plot.
   */
  animation?: boolean | PlotAnimationOptions;
  className?: string;
  style?: CSSProperties;
  onRendererChanged?: (name: string) => void;
  /**
   * Called whenever the viewport changes, in data units, including while
   * dragging and as the plot follows its data, with the range of every axis.
   */
  onViewportChanged?: (viewport: Bounds, axes: PlotAxisRanges) => void;
  /**
   * Called once a zoom, pan, or reset has settled, but never as the plot
   * follows its data.
   */
  onRelayout?: (relayout: PlotRelayout) => void;
  /** Called after every frame the renderer draws. */
  onFrame?: () => void;
  /** Called when the points under the cursor change, including to none. */
  onHover?: (hover: PlotHover | undefined) => void;
  /** Called for a click on the plot area, with what the tooltip shows there. */
  onClick?: (click: PlotClick) => void;
  /**
   * Called for a click on a legend entry, which shows or hides its series
   * unless this returns `false`, or a promise of `false`.
   */
  onLegendClick?: PlotLegendClickHandler;
  /**
   * Called for a double click on a legend entry, which shows its series
   * alone unless this returns `false`, or a promise of `false`.
   */
  onLegendDoubleClick?: PlotLegendClickHandler;
  /** Called when series are hidden or shown, with the ids of those hidden. */
  onVisibilityChanged?: (hiddenSeries: string[]) => void;
  onError?: (error: unknown) => void;
}

const CONTAINER_STYLE: CSSProperties = { width: '100%', height: '100%' };

/**
 * Renders a {@link PlotDataSource}.
 *
 * All of the work happens in {@link PlotView}; this component only manages its
 * lifetime and forwards events.
 */
export function Plot({
  source,
  rendererPreference,
  registry,
  theme,
  followCssTheme,
  interactive,
  wheel,
  initialViewport,
  smoothZoom,
  tooltip,
  legendPosition,
  xScale,
  yScale,
  aspectRatio,
  animation,
  className,
  style,
  onRendererChanged,
  onViewportChanged,
  onRelayout,
  onFrame,
  onHover,
  onClick,
  onLegendClick,
  onLegendDoubleClick,
  onVisibilityChanged,
  onError,
}: PlotProps): JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<PlotView | null>(null);

  // Latest values are read through refs so changing them does not recreate the view
  const callbacks = {
    onRendererChanged,
    onViewportChanged,
    onRelayout,
    onFrame,
    onHover,
    onClick,
    onLegendClick,
    onLegendDoubleClick,
    onVisibilityChanged,
    onError,
  };
  const callbacksRef = useRef(callbacks);
  callbacksRef.current = callbacks;

  const themeRef = useRef(theme);
  themeRef.current = theme;

  const initialViewportRef = useRef(initialViewport);
  initialViewportRef.current = initialViewport;

  const tooltipRef = useRef(tooltip);
  tooltipRef.current = tooltip;

  const legendPositionRef = useRef(legendPosition);
  legendPositionRef.current = legendPosition;

  const animationRef = useRef(animation);
  animationRef.current = animation;

  const scalesRef = useRef({ xScale, yScale });
  scalesRef.current = { xScale, yScale };

  // Hit testing is skipped when nothing shows the result, so only listen when asked
  const hasHoverListener = onHover != null;
  const hasClickListener = onClick != null;

  useEffect(
    function createView() {
      const container = containerRef.current;
      if (container == null) {
        return undefined;
      }
      const plotView = new PlotView(container, source, {
        rendererPreference,
        registry,
        theme: themeRef.current,
        followCssTheme,
        interactive,
        wheel,
        initialViewport: initialViewportRef.current,
        smoothZoom,
        tooltip: tooltipRef.current,
        legendPosition: legendPositionRef.current,
        xScale: scalesRef.current.xScale,
        yScale: scalesRef.current.yScale,
        aspectRatio,
        animation: animationRef.current,
      });
      plotView.addEventListener('rendererchanged', ({ name }) =>
        callbacksRef.current.onRendererChanged?.(name)
      );
      plotView.addEventListener('viewportchanged', ({ viewport }) =>
        callbacksRef.current.onViewportChanged?.(
          viewport,
          plotView.getAxisRanges()
        )
      );
      plotView.addEventListener('relayout', relayout =>
        callbacksRef.current.onRelayout?.(relayout)
      );
      plotView.addEventListener('visibilitychanged', ({ hiddenSeries }) =>
        callbacksRef.current.onVisibilityChanged?.(hiddenSeries)
      );
      const stopLegendClicks = listenForLegendClicks(
        plotView,
        () => callbacksRef.current
      );
      plotView.addEventListener('error', ({ error }) =>
        callbacksRef.current.onError?.(error)
      );
      plotView.addEventListener('frame', () =>
        callbacksRef.current.onFrame?.()
      );
      plotView.initialize().catch(error => {
        callbacksRef.current.onError?.(error);
      });
      setView(plotView);
      return () => {
        stopLegendClicks();
        plotView.destroy();
        setView(null);
      };
    },
    [
      source,
      rendererPreference,
      registry,
      followCssTheme,
      interactive,
      wheel,
      smoothZoom,
      aspectRatio,
    ]
  );

  useEffect(
    function listenForHover() {
      if (view == null || !hasHoverListener) {
        return undefined;
      }
      const listener = ({ hover }: { hover: PlotHover | undefined }) =>
        callbacksRef.current.onHover?.(hover);
      view.addEventListener('hover', listener);
      return () => view.removeEventListener('hover', listener);
    },
    [view, hasHoverListener]
  );

  useEffect(
    function listenForClicks() {
      if (view == null || !hasClickListener) {
        return undefined;
      }
      const listener = (click: PlotClick) =>
        callbacksRef.current.onClick?.(click);
      view.addEventListener('click', listener);
      return () => view.removeEventListener('click', listener);
    },
    [view, hasClickListener]
  );

  useEffect(
    function applyTooltip() {
      view?.setTooltip(tooltip);
    },
    [view, tooltip]
  );

  useEffect(
    function applyLegendPosition() {
      view?.setLegendPosition(legendPosition);
    },
    [view, legendPosition]
  );

  useEffect(
    function applyAnimation() {
      view?.setAnimation(animation);
    },
    [view, animation]
  );

  useEffect(
    function applyScales() {
      view?.setScales({ x: xScale, y: yScale });
    },
    [view, xScale, yScale]
  );

  useEffect(
    function applyTheme() {
      view?.setTheme(theme);
    },
    [view, theme]
  );

  return (
    <div
      ref={containerRef}
      className={className}
      style={style ?? CONTAINER_STYLE}
    />
  );
}

export default Plot;
