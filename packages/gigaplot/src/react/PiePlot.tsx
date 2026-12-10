import { useEffect, useRef, useState, type CSSProperties } from 'react';
import type { PlotDataSource } from '../model/PlotDataSource';
import type { PlotThemeOverrides } from '../theme/PlotTheme';
import type { PlotAnimationOptions } from '../view/seriesAnimation';
import type { PlotLegendPosition } from '../view/LegendPainter';
import type { PieHover } from '../view/PieHoverPainter';
import { PieView, type PieOptions } from '../view/PieView';

export interface PiePlotProps extends PieOptions {
  /** A source of `pie` series, drawn side by side. */
  source: PlotDataSource;
  /**
   * Applied on top of the Deephaven chart CSS variables in scope, such as a
   * `colorway` for the slices. Keep the object identity stable between
   * renders.
   */
  theme?: PlotThemeOverrides;
  /** Follows page theme switches by re-reading CSS variables. Defaults to true. */
  followCssTheme?: boolean;
  /** Outlines the slice under the cursor and lists its values. Defaults to true. */
  tooltip?: boolean;
  /**
   * Moves slices to their new sizes and places when the data changes:
   * what is new grows from nothing, and what is gone shrinks away. `true`
   * animates with the defaults. Defaults to false. Changing it does not
   * recreate the chart.
   */
  animation?: boolean | PlotAnimationOptions;
  /** Where to list the slices. Defaults to `right`. */
  legendPosition?: PlotLegendPosition;
  className?: string;
  style?: CSSProperties;
  onRendererChanged?: (name: string) => void;
  /** Called after every frame drawn. */
  onFrame?: () => void;
  /** Called when the slice under the cursor changes, including to none. */
  onHover?: (hover: PieHover | undefined) => void;
  onError?: (error: unknown) => void;
}

const CONTAINER_STYLE: CSSProperties = { width: '100%', height: '100%' };

/**
 * Renders a {@link PlotDataSource} of `pie` series. All of the work happens
 * in {@link PieView}; this component only manages its lifetime, forwards
 * events, and applies changed options without recreating it.
 */
export function PiePlot({
  source,
  theme,
  followCssTheme,
  tooltip,
  animation,
  legendPosition,
  hole,
  sort,
  direction,
  rotation,
  textInfo,
  opacity,
  className,
  style,
  onRendererChanged,
  onFrame,
  onHover,
  onError,
}: PiePlotProps): JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<PieView | null>(null);

  // Latest values are read through refs so changing them does not recreate the view
  const callbacksRef = useRef({ onRendererChanged, onFrame, onHover, onError });
  callbacksRef.current = { onRendererChanged, onFrame, onHover, onError };
  const initialRef = useRef({
    theme,
    tooltip,
    animation,
    legendPosition,
    pieOptions: { hole, sort, direction, rotation, textInfo, opacity },
  });
  initialRef.current = {
    theme,
    tooltip,
    animation,
    legendPosition,
    pieOptions: { hole, sort, direction, rotation, textInfo, opacity },
  };

  const hasHoverListener = onHover != null;

  useEffect(
    function createView() {
      const container = containerRef.current;
      if (container == null) {
        return undefined;
      }
      const initial = initialRef.current;
      const pieView = new PieView(container, source, {
        ...initial.pieOptions,
        theme: initial.theme,
        followCssTheme,
        tooltip: initial.tooltip,
        animation: initial.animation,
        legendPosition: initial.legendPosition,
      });
      pieView.addEventListener('rendererchanged', ({ name }) =>
        callbacksRef.current.onRendererChanged?.(name)
      );
      pieView.addEventListener('error', ({ error }) =>
        callbacksRef.current.onError?.(error)
      );
      pieView.addEventListener('frame', () => callbacksRef.current.onFrame?.());
      pieView.initialize().catch(error => {
        callbacksRef.current.onError?.(error);
      });
      setView(pieView);
      return () => {
        pieView.destroy();
        setView(null);
      };
    },
    [source, followCssTheme]
  );

  useEffect(
    function listenForHover() {
      if (view == null || !hasHoverListener) {
        return undefined;
      }
      const listener = ({ hover }: { hover: PieHover | undefined }) =>
        callbacksRef.current.onHover?.(hover);
      view.addEventListener('hover', listener);
      return () => view.removeEventListener('hover', listener);
    },
    [view, hasHoverListener]
  );

  useEffect(
    function applyPieOptions() {
      view?.setPieOptions({
        hole,
        sort,
        direction,
        rotation,
        textInfo,
        opacity,
      });
    },
    [view, hole, sort, direction, rotation, textInfo, opacity]
  );

  useEffect(
    function applyAnimation() {
      view?.setAnimation(animation);
    },
    [view, animation]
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

export default PiePlot;
