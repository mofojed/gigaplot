import { useEffect, useMemo, useState } from "react";
import { useApi } from "@deephaven/jsapi-bootstrap";
import type { dh as DhType } from "@deephaven/jsapi-types";
import {
  PiePlot,
  type PieDirection,
  type PieTextPart,
  type PlotLegendPosition,
  type PlotThemeOverrides,
} from "gigaplot";
import PieTableSource from "./PieTableSource";
import { useAnimationOptions, type AnimationProp } from "./animationOptions";
import {
  toServerPieClick,
  toServerPieLegendClick,
  type ServerCallback,
} from "./plotEvents";
import { useFetchedTable } from "./useFetchedTable";
import { useServerEvent, useServerLegendClick } from "./useServerEvents";

const CONTAINER_STYLE = {
  position: "relative",
  width: "100%",
  height: "100%",
} as const;

/** A pie, as `gigaplot.py` sends it. */
export interface PieGigaplotViewProps {
  type: "pie";
  /** The slices, a row each, summed and ranked on the server. */
  table?: DhType.WidgetExportedObject;
  title?: string | null;
  /** Names the values in tooltips. */
  valueLabel?: string | null;
  /** Fraction of the radius cut out of the middle. */
  hole?: number | null;
  /** Orders slices from largest to smallest. */
  sort?: boolean | null;
  direction?: PieDirection | null;
  /** Degrees clockwise from 12 o'clock the first slice starts at. */
  rotation?: number | null;
  /** What to write on each slice. */
  textInfo?: PieTextPart[] | null;
  /** Opacity of the slices, from 0 to 1. */
  opacity?: number | null;
  /** Colors for slices in turn, in place of the theme's colorway. */
  colorway?: string[] | null;
  /** Colors of slices by label. */
  colorMap?: Record<string, string> | null;
  tooltip?: boolean | null;
  legendPosition?: PlotLegendPosition | null;
  /** Animates changes as the table ticks. See `AnimationProp`. */
  animation?: AnimationProp;
  /** Called with the slice clicked. See `toServerPieClick`. */
  onClick?: ServerCallback | null;
  /**
   * Called for a click on a legend entry, which hides or shows its slices
   * once it returns, unless it returns `False`.
   */
  onLegendClick?: ServerCallback | null;
}

export function PieGigaplotView({
  table: exportedTable,
  valueLabel,
  hole,
  sort,
  direction,
  rotation,
  textInfo,
  opacity,
  colorway,
  colorMap,
  tooltip,
  legendPosition,
  animation,
  onClick,
  onLegendClick,
}: PieGigaplotViewProps): JSX.Element {
  const dh = useApi();
  const handleClick = useServerEvent(onClick, toServerPieClick);
  const handleLegendClick = useServerLegendClick(
    onLegendClick,
    toServerPieLegendClick,
  );
  const animationOptions = useAnimationOptions(animation);
  const [error, setError] = useState<unknown>(null);

  // Lists and dicts are recreated on every document update, so compare their contents
  const colorMapKey = JSON.stringify(colorMap ?? null);
  const source = useMemo(
    () =>
      new PieTableSource(dh, {
        name: valueLabel ?? "",
        sliceColors: JSON.parse(colorMapKey) as Record<string, string> | null,
      }),
    [dh, valueLabel, colorMapKey],
  );

  useEffect(() => {
    setError(null);
    return () => source.close();
  }, [source]);

  const setTable = useMemo(() => source.setTable.bind(source), [source]);
  useFetchedTable(exportedTable, setTable, setError);

  const colorwayKey = JSON.stringify(colorway ?? null);
  const theme = useMemo<PlotThemeOverrides | undefined>(() => {
    const parsed = JSON.parse(colorwayKey) as string[] | null;
    return parsed != null ? { colorway: parsed } : undefined;
  }, [colorwayKey]);
  const textInfoKey = JSON.stringify(textInfo ?? null);
  const parsedTextInfo = useMemo(
    () => (JSON.parse(textInfoKey) as PieTextPart[] | null) ?? undefined,
    [textInfoKey],
  );

  return (
    <div style={CONTAINER_STYLE}>
      {error != null && <div>{`${error}`}</div>}
      {/* Reads the Deephaven chart theme from CSS and follows theme switches */}
      {error == null && (
        <PiePlot
          source={source}
          theme={theme}
          hole={hole ?? undefined}
          sort={sort ?? undefined}
          direction={direction ?? undefined}
          rotation={rotation ?? undefined}
          textInfo={parsedTextInfo}
          opacity={opacity ?? undefined}
          tooltip={tooltip ?? undefined}
          legendPosition={legendPosition ?? undefined}
          animation={animationOptions}
          onClick={handleClick}
          onLegendClick={handleLegendClick}
          onError={setError}
        />
      )}
    </div>
  );
}

export default PieGigaplotView;
