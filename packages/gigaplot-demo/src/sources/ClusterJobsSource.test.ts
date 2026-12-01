import type { SeriesDelta } from "gigaplot";
import {
  ClusterJobsSource,
  FAILED_SERIES_ID,
  RUNNING_SERIES_ID,
} from "./ClusterJobsSource";

const HOUR = 3_600_000;
const START = Date.parse("2026-03-02T00:00:00Z");

function makeSource(): ClusterJobsSource {
  return new ClusterJobsSource({
    kinds: [
      { id: "batch", name: "Batch" },
      { id: "etl", name: "ETL" },
    ],
    pools: [
      {
        name: "batch",
        machines: 3,
        kind: "batch",
        meanJobMs: HOUR,
        meanGapMs: HOUR / 4,
      },
      {
        name: "etl",
        machines: 2,
        kind: "etl",
        meanJobMs: HOUR / 2,
        meanGapMs: HOUR / 4,
        hours: [0, 6],
      },
    ],
    startMs: START,
    historyMs: 48 * HOUR,
    tickMs: HOUR,
    intervalMs: 100,
    failureRate: 0.1,
    mixRate: 0,
    seed: 5,
  });
}

it("only starts a pool's jobs within its hours", async () => {
  const source = makeSource();
  const shape = await source.getShape();
  expect(shape.series.map((series) => series.id)).toEqual([
    "batch",
    "etl",
    RUNNING_SERIES_ID,
    FAILED_SERIES_ID,
  ]);
  const { data } = await source.requestSeriesData({
    seriesId: "etl",
    viewport: { xMin: START, xMax: START + 48 * HOUR, yMin: -5, yMax: 1 },
    pixelSize: { width: 1000, height: 100 },
    style: {},
  });
  expect(data.length).toBeGreaterThan(0);
  for (let i = 0; i < data.length; i += 1) {
    expect(((data.x[i] - START) / HOUR) % 24).toBeLessThan(6);
    // ETL machines are the last two rows, numbered down from the top
    expect([-3, -4]).toContain(data.y[i]);
  }
});

it("grows running jobs to now and appends those that finish on each tick", () => {
  const source = makeSource();
  const deltas: SeriesDelta[] = [];
  source.addEventListener("datachanged", (event) =>
    deltas.push(...event.deltas),
  );
  const before = source.getJobCount();

  source.tick();

  const running = deltas.find((delta) => delta.seriesId === RUNNING_SERIES_ID);
  expect(running).toMatchObject({ type: "update", offset: 0 });
  if (running?.type === "update") {
    expect(running.data.length).toBe(5);
    expect(Array.from(running.data.xEnd ?? [])).toEqual(
      Array(5).fill(START + 49 * HOUR),
    );
  }
  expect(deltas.some((delta) => delta.type === "append")).toBe(true);
  expect(source.getJobCount()).toBeGreaterThan(before);
});
