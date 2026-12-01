import {
  StaticDataSource,
  createBusinessCalendarScale,
  createCategoryFormatter,
  createCategoryTicks,
  createGanttSeriesData,
  createRandom,
  ensureSeriesCapacity,
  type Bounds,
  type GanttSeriesData,
} from "gigaplot";

const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 24 * MS_PER_HOUR;

/** Work runs from 8:00 to 17:00, Monday to Friday. */
const WORK_DAY_START_HOUR = 8;
const WORK_DAY_HOURS = 9;
const WORK_DAY_MS = WORK_DAY_HOURS * MS_PER_HOUR;

/** The Monday the schedule starts. */
const SCHEDULE_START = Date.parse("2026-01-05T00:00:00Z");

/**
 * Working hours only, so a task's bar is as long as the hours it takes, and
 * nights and weekends take no room.
 */
export const WORKING_HOURS_SCALE = createBusinessCalendarScale({
  timeZone: "UTC",
  sessions: [["08:00", "17:00"]],
});

interface Trade {
  id: string;
  name: string;
  /** Working days after its level starts that the trade starts. */
  offsetDays: number;
  tasks: string[];
}

/** The trades of each level, in the order they work, with their tasks. */
const TRADES: Trade[] = [
  {
    id: "sitework",
    name: "Sitework",
    offsetDays: 0,
    tasks: [
      "Clear site",
      "Rough grade",
      "Install drainage",
      "Compact subgrade",
    ],
  },
  {
    id: "foundations",
    name: "Foundations",
    offsetDays: 1,
    tasks: [
      "Excavate footings",
      "Place footing rebar",
      "Pour footings",
      "Strip footing forms",
      "Backfill foundations",
    ],
  },
  {
    id: "steel",
    name: "Structural steel",
    offsetDays: 2,
    tasks: ["Erect columns", "Erect beams", "Install metal deck", "Bolt up"],
  },
  {
    id: "framing",
    name: "Framing",
    offsetDays: 3,
    tasks: [
      "Lay out walls",
      "Frame exterior walls",
      "Frame interior walls",
      "Set door frames",
      "Install backing",
      "Inspect framing",
    ],
  },
  {
    id: "finishes",
    name: "Finishes",
    offsetDays: 5,
    tasks: [
      "Hang drywall",
      "Prime walls",
      "Paint walls",
      "Install ceilings",
      "Lay flooring",
      "Install casework",
    ],
  },
  {
    id: "commissioning",
    name: "Commissioning",
    offsetDays: 7,
    tasks: [
      "Start air systems",
      "Balance water systems",
      "Verify controls",
      "Test life safety",
      "Complete performance tests",
      "Train operators",
    ],
  },
];

/** Id of the series of level and trade summaries. */
export const SUMMARY_SERIES_ID = "summary";

/**
 * Epoch milliseconds a number of working milliseconds into the schedule,
 * counting only 8:00 to 17:00 on weekdays.
 */
function workingTime(workingMs: number): number {
  const day = Math.floor(workingMs / WORK_DAY_MS);
  const within = workingMs - day * WORK_DAY_MS;
  const week = Math.floor(day / 5);
  return (
    SCHEDULE_START +
    (week * 7 + (day % 5)) * MS_PER_DAY +
    WORK_DAY_START_HOUR * MS_PER_HOUR +
    within
  );
}

/** Appends one bar, growing the series as needed. */
function push(
  series: GanttSeriesData,
  start: number,
  end: number,
  row: number,
): void {
  ensureSeriesCapacity(series, series.length + 1);
  /* eslint-disable no-param-reassign */
  series.x[series.length] = start;
  series.xEnd[series.length] = end;
  series.y[series.length] = row;
  series.length += 1;
  /* eslint-enable no-param-reassign */
}

/**
 * The first rows and weeks of a schedule, at a size to read, with a row of
 * room at the top for the legend.
 */
export const SCHEDULE_INITIAL_VIEWPORT: Bounds = {
  xMin: workingTime(0) - 4 * MS_PER_HOUR,
  xMax: workingTime(0) + 21 * MS_PER_DAY,
  yMin: -31.5,
  yMax: 1.5,
};

/**
 * A construction schedule as long as a portfolio of buildings: level after
 * level, each a summary row, then its trades, each a summary row over its
 * tasks, one task per row. Levels start an hour of work apart, so the
 * schedule runs down and to the right for years.
 *
 * Tasks are a series per trade, and the summaries one of their own. Rows are
 * numbered down from the top and labelled with the names of their tasks.
 */
export function createConstructionSchedule(
  rowCount: number,
  seed = 1,
): StaticDataSource {
  const random = createRandom(seed);
  const labels: string[] = new Array(rowCount);
  const summary = createGanttSeriesData(1024);
  const trades = TRADES.map(() => createGanttSeriesData(1024));
  let row = 0;
  for (let level = 1; row < rowCount; level += 1) {
    const levelStart = (level - 1) * MS_PER_HOUR;
    const levelRow = row;
    labels[row] = `Level ${level}`;
    row += 1;
    let levelEnd = levelStart;
    for (let t = 0; t < TRADES.length && row < rowCount; t += 1) {
      const trade = TRADES[t];
      const tradeRow = row;
      labels[row] = `Level ${level} · ${trade.name}`;
      row += 1;
      const tradeStart = levelStart + trade.offsetDays * WORK_DAY_MS;
      let tradeEnd = tradeStart;
      const taskCount = 3 + Math.floor(random() * 10);
      // Tasks start in order, a few hours apart, and last from half a day
      // to two weeks of work
      let start = tradeStart;
      for (let k = 0; k < taskCount && row < rowCount; k += 1) {
        const hours = 4 + Math.floor(random() * random() * 86);
        const end = start + hours * MS_PER_HOUR;
        labels[row] = trade.tasks[Math.floor(random() * trade.tasks.length)];
        push(trades[t], workingTime(start), workingTime(end), -row);
        tradeEnd = Math.max(tradeEnd, end);
        row += 1;
        start += Math.floor(random() * 4) * MS_PER_HOUR;
      }
      push(summary, workingTime(tradeStart), workingTime(tradeEnd), -tradeRow);
      levelEnd = Math.max(levelEnd, tradeEnd);
    }
    push(summary, workingTime(levelStart), workingTime(levelEnd), -levelRow);
  }

  const rows = { reversed: true };
  return new StaticDataSource(
    [
      ...TRADES.map(({ id, name }, t) => ({
        id,
        name,
        type: "gantt" as const,
        style: { barLabels: true },
        data: trades[t],
      })),
      {
        id: SUMMARY_SERIES_ID,
        name: "Summary",
        type: "gantt",
        // Thin and grey, like the brackets of a schedule's summary rows
        style: { barLabels: true, barHeight: 0.3, color: "#8f8f8f" },
        data: summary,
      },
    ],
    {
      title: `Construction schedule: ${rowCount.toLocaleString("en-US")} rows`,
      xAxisLabel: "Working hours (UTC)",
      yAxisTicks: createCategoryTicks(labels, rows),
      yAxisFormatter: createCategoryFormatter(labels, rows),
      xScale: WORKING_HOURS_SCALE,
    },
  );
}
