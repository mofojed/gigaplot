import { useEffect, useRef, useState, type CSSProperties } from 'react';
import type { PlotDataSource } from '../model/PlotDataSource';
import type { PlotThemeOverrides } from '../theme/PlotTheme';
import type { PlotAnimationOptions } from '../view/seriesAnimation';
import type { SankeyHover } from '../view/SankeyHoverPainter';
import { SankeyView, type SankeyOptions } from '../view/SankeyView';

export interface SankeyPlotProps extends SankeyOptions {
  /** A source of `sankey` series, drawn side by side. */
  source: PlotDataSource;
  /**
   * Applied on top of the Deephaven chart CSS variables in scope, such as a
   * `colorway` for the nodes, or `sankeyNodeWidth`. Keep the object identity
   * stable between renders.
   */
  theme?: PlotThemeOverrides;
  /** Follows page theme switches by re-reading CSS variables. Defaults to true. */
  followCssTheme?: boolean;
  /** Highlights the node or link under the cursor and lists its values. Defaults to true. */
  tooltip?: boolean;
  /**
   * Moves nodes and links to their new sizes and places when the data changes:
   * what is new grows from nothing, and what is gone shrinks away. `true`
   * animates with the defaults. Defaults to false. Changing it does not
   * recreate the chart.
   */
  animation?: boolean | PlotAnimationOptions;
  className?: string;
  style?: CSSProperties;
  onRendererChanged?: (name: string) => void;
  /** Called after every frame drawn. */
  onFrame?: () => void;
  /** Called when the node or link under the cursor changes, including to none. */
  onHover?: (hover: SankeyHover | undefined) => void;
  /** Called for a click on a node or link, with what was clicked. */
  onClick?: (target: SankeyHover) => void;
  onError?: (error: unknown) => void;
}

const CONTAINER_STYLE: CSSProperties = { width: '100%', height: '100%' };

/**
 * Renders a {@link PlotDataSource} of `sankey` series. All of the work
 * happens in {@link SankeyView}; this component only manages its lifetime,
 * forwards events, and applies changed options without recreating it.
 */
export function SankeyPlot({
  source,
  theme,
  followCssTheme,
  tooltip,
  animation,
  nodeAlign,
  className,
  style,
  onRendererChanged,
  onFrame,
  onHover,
  onClick,
  onError,
}: SankeyPlotProps): JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<SankeyView | null>(null);

  // Latest values are read through refs so changing them does not recreate the view
  const callbacks = { onRendererChanged, onFrame, onHover, onClick, onError };
  const callbacksRef = useRef(callbacks);
  callbacksRef.current = callbacks;
  const initialRef = useRef({ theme, tooltip, animation, nodeAlign });
  initialRef.current = { theme, tooltip, animation, nodeAlign };

  const hasHoverListener = onHover != null;

  useEffect(
    function createView() {
      const container = containerRef.current;
      if (container == null) {
        return undefined;
      }
      const initial = initialRef.current;
      const sankeyView = new SankeyView(container, source, {
        nodeAlign: initial.nodeAlign,
        theme: initial.theme,
        followCssTheme,
        tooltip: initial.tooltip,
        animation: initial.animation,
      });
      sankeyView.addEventListener('rendererchanged', ({ name }) =>
        callbacksRef.current.onRendererChanged?.(name)
      );
      sankeyView.addEventListener('error', ({ error }) =>
        callbacksRef.current.onError?.(error)
      );
      sankeyView.addEventListener('frame', () =>
        callbacksRef.current.onFrame?.()
      );
      sankeyView.addEventListener('click', target =>
        callbacksRef.current.onClick?.(target)
      );
      sankeyView.initialize().catch(error => {
        callbacksRef.current.onError?.(error);
      });
      setView(sankeyView);
      return () => {
        sankeyView.destroy();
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
      const listener = ({ hover }: { hover: SankeyHover | undefined }) =>
        callbacksRef.current.onHover?.(hover);
      view.addEventListener('hover', listener);
      return () => view.removeEventListener('hover', listener);
    },
    [view, hasHoverListener]
  );

  useEffect(
    function applySankeyOptions() {
      view?.setSankeyOptions({ nodeAlign });
    },
    [view, nodeAlign]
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

export default SankeyPlot;
