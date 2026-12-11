import { useEffect, useMemo, useState } from "react";
import { useApi } from "@deephaven/jsapi-bootstrap";
import type { dh as DhType } from "@deephaven/jsapi-types";
import {
  SankeyPlot,
  type PlotThemeOverrides,
  type SankeyNodeAlign,
} from "gigaplot";
import SankeyTableSource from "./SankeyTableSource";
import { useAnimationOptions, type AnimationProp } from "./animationOptions";
import { toServerSankeyClick, type ServerCallback } from "./plotEvents";
import { useFetchedTable } from "./useFetchedTable";
import { useServerEvent } from "./useServerEvents";

const CONTAINER_STYLE = {
  position: "relative",
  width: "100%",
  height: "100%",
} as const;

/** A Sankey diagram, as `gigaplot.py` sends it. */
export interface SankeyGigaplotViewProps {
  type: "sankey";
  /** The links, a row each, summed on the server. */
  table?: DhType.WidgetExportedObject;
  title?: string | null;
  /** Names link values in tooltips. */
  valueLabel?: string | null;
  /** Which column each node goes in. */
  nodeAlign?: SankeyNodeAlign | null;
  /** Width of each node in pixels. */
  nodeWidth?: number | null;
  /** Space between the nodes of a column in pixels. */
  nodePadding?: number | null;
  /** Opacity of the links, from 0 to 1. */
  linkOpacity?: number | null;
  /** Colors for nodes in turn, in place of the theme's colorway. */
  colorway?: string[] | null;
  /** Colors of nodes by name. */
  colorMap?: Record<string, string> | null;
  tooltip?: boolean | null;
  /** Animates changes as the table ticks. See `AnimationProp`. */
  animation?: AnimationProp;
  /** Called with the node or link clicked. See `toServerSankeyClick`. */
  onClick?: ServerCallback | null;
}

export function SankeyGigaplotView({
  table: exportedTable,
  title,
  valueLabel,
  nodeAlign,
  nodeWidth,
  nodePadding,
  linkOpacity,
  colorway,
  colorMap,
  tooltip,
  animation,
  onClick,
}: SankeyGigaplotViewProps): JSX.Element {
  const dh = useApi();
  const handleClick = useServerEvent(onClick, toServerSankeyClick);
  const animationOptions = useAnimationOptions(animation);
  const [error, setError] = useState<unknown>(null);

  // Lists and dicts are recreated on every document update, so compare their contents
  const colorMapKey = JSON.stringify(colorMap ?? null);
  const source = useMemo(
    () =>
      new SankeyTableSource(dh, {
        name: valueLabel ?? "",
        title,
        nodeColors: JSON.parse(colorMapKey) as Record<string, string> | null,
      }),
    [dh, valueLabel, title, colorMapKey],
  );

  useEffect(() => {
    setError(null);
    return () => source.close();
  }, [source]);

  const setTable = useMemo(() => source.setTable.bind(source), [source]);
  useFetchedTable(exportedTable, setTable, setError);

  const colorwayKey = JSON.stringify(colorway ?? null);
  const theme = useMemo<PlotThemeOverrides | undefined>(() => {
    const overrides: PlotThemeOverrides = {};
    const parsed = JSON.parse(colorwayKey) as string[] | null;
    if (parsed != null) {
      overrides.colorway = parsed;
    }
    if (nodeWidth != null) {
      overrides.sankeyNodeWidth = nodeWidth;
    }
    if (nodePadding != null) {
      overrides.sankeyNodePadding = nodePadding;
    }
    if (linkOpacity != null) {
      overrides.sankeyLinkOpacity = linkOpacity;
    }
    return Object.keys(overrides).length > 0 ? overrides : undefined;
  }, [colorwayKey, nodeWidth, nodePadding, linkOpacity]);

  return (
    <div style={CONTAINER_STYLE}>
      {error != null && <div>{`${error}`}</div>}
      {/* Reads the Deephaven chart theme from CSS and follows theme switches */}
      {error == null && (
        <SankeyPlot
          source={source}
          theme={theme}
          nodeAlign={nodeAlign ?? undefined}
          tooltip={tooltip ?? undefined}
          animation={animationOptions}
          onClick={handleClick}
          onError={setError}
        />
      )}
    </div>
  );
}

export default SankeyGigaplotView;
