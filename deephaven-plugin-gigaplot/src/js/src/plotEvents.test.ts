import type { PlotHoverPoint } from "gigaplot";
import { InstantAxis } from "./instants";
import {
  toServerClick,
  toServerLegendClick,
  toServerRelayout,
  type LayeredEventContext,
} from "./plotEvents";

function makeContext(
  instants: Record<string, InstantAxis>,
): LayeredEventContext {
  return {
    getAxisInstants: (axisId) => instants[axisId],
    getCategory: (layer, row) =>
      layer === 1 && row === -2 ? "Deploy" : undefined,
  };
}

const POINT: PlotHoverPoint = {
  seriesId: "0:Price",
  seriesIndex: 0,
  name: "Price",
  type: "line",
  color: "red",
  x: 1.5,
  y: 10,
};

it("sends Instants as exact epoch nanoseconds and numbers as they are", () => {
  const time = new InstantAxis();
  // 2024-01-01T00:00:00.000000001Z, past what a float holds exactly
  const plotX = time.toPlotValue("1704067200000000001");
  const event = toServerClick(
    { x: plotX, y: 10, points: [{ ...POINT, x: plotX }] },
    makeContext({ x: time }),
  );
  expect(event).toEqual({
    x: "1704067200000000001",
    y: 10,
    points: [
      {
        series: "Price",
        layer: 0,
        type: "line",
        x: "1704067200000000001",
        y: 10,
      },
    ],
  });
});

it("names a gantt bar's category and a bar's open, high, low, and close", () => {
  const { points } = toServerClick(
    {
      x: 0,
      y: 0,
      points: [
        {
          ...POINT,
          seriesId: "1:Phase",
          type: "gantt",
          x: 1,
          xEnd: 2,
          y: -2,
        },
        {
          ...POINT,
          seriesId: "2:Bars",
          type: "candlestick",
          y: 4,
          open: 1,
          high: 5,
          low: 0.5,
        },
      ],
    },
    makeContext({}),
  ) as { points: unknown[] };
  expect(points).toEqual([
    expect.objectContaining({ layer: 1, x_end: 2, category: "Deploy" }),
    expect.objectContaining({ open: 1, high: 5, low: 0.5, close: 4 }),
  ]);
});

it("sends each axis' range, by id", () => {
  const time = new InstantAxis();
  const min = time.toPlotValue("1704067200000000000");
  expect(
    toServerRelayout(
      {
        viewport: { xMin: min, xMax: min + 1e9, yMin: 0, yMax: 1 },
        axes: {
          x: { min, max: min + 1e9 },
          y: { min: 0, max: 1 },
          y2: { min: -1, max: Infinity },
        },
      },
      makeContext({ x: time }),
    ),
  ).toEqual({
    x: ["1704067200000000000", "1704067201000000000"],
    y: [0, 1],
    y2: [-1, null],
  });
});

it("says whether a legend entry was hidden before the click", () => {
  expect(
    toServerLegendClick({
      seriesId: "1:Volume",
      name: "Volume",
      hiddenSeries: ["1:Volume"],
      defaultPrevented: false,
      preventDefault: () => undefined,
    }),
  ).toEqual({ series: "Volume", layer: 1, hidden: true });
});
