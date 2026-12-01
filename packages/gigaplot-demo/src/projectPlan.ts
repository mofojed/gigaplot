import {
  StaticDataSource,
  createBusinessCalendarScale,
  createCategoryFormatter,
  createCategoryTicks,
  ganttSeriesDataFromArrays,
} from "gigaplot";

const MS_PER_DAY = 86_400_000;

/** The Monday the project starts. */
const PROJECT_START = Date.parse("2026-03-02T00:00:00Z");

/**
 * A work week in UTC, so weekends take no room and a task's bar is as long
 * as the working days it takes.
 */
const WORK_WEEK_SCALE = createBusinessCalendarScale({
  timeZone: "UTC",
  sessions: [["00:00", "24:00"]],
  businessDays: [1, 2, 3, 4, 5],
});

/** `[name, start, duration]`, in working days from the start of the project. */
type Task = [string, number, number];

const PHASES: { id: string; name: string; tasks: Task[] }[] = [
  {
    id: "plan",
    name: "Plan",
    tasks: [
      ["Kickoff", 0, 1],
      ["Requirements", 1, 5],
      ["Budget approval", 4, 3],
      ["Hiring", 2, 15],
    ],
  },
  {
    id: "design",
    name: "Design",
    tasks: [
      ["Architecture", 6, 8],
      ["UX research", 6, 6],
      ["Wireframes", 12, 5],
      ["Design review", 17, 1],
    ],
  },
  {
    id: "build",
    name: "Build",
    tasks: [
      ["Data model", 14, 6],
      ["API", 18, 12],
      ["Renderer", 18, 15],
      ["Web client", 22, 14],
      ["Documentation", 30, 10],
    ],
  },
  {
    id: "test",
    name: "Test",
    tasks: [
      ["Unit tests", 20, 20],
      ["Integration tests", 32, 8],
      ["Load tests", 36, 6],
      ["Beta", 40, 10],
      ["Bug bash", 44, 3],
    ],
  },
  {
    id: "launch",
    name: "Launch",
    tasks: [
      ["Marketing site", 38, 10],
      ["Release candidate", 48, 2],
      ["Launch", 50, 1],
      ["Retrospective", 52, 1],
    ],
  },
];

/** Epoch milliseconds of the start of a working day, counted from the project start. */
function workingDay(days: number): number {
  const weeks = Math.floor(days / 5);
  return PROJECT_START + (weeks * 7 + (days % 5)) * MS_PER_DAY;
}

/** Task names, top row first, in the order the phases list them. */
export const PROJECT_TASK_NAMES = PHASES.flatMap((phase) =>
  phase.tasks.map(([name]) => name),
);

/**
 * A software project plan: a row per task, numbered down from the top, and a
 * series per phase, over working days.
 */
export function createProjectPlanSource(): StaticDataSource {
  const rows = { reversed: true };
  let row = 0;
  return new StaticDataSource(
    PHASES.map(({ id, name, tasks }) => {
      const starts: number[] = [];
      const ends: number[] = [];
      const rowValues: number[] = [];
      tasks.forEach(([, start, duration]) => {
        starts.push(workingDay(start));
        // Ends at the end of its last day, which is the start of the next
        ends.push(workingDay(start + duration - 1) + MS_PER_DAY);
        rowValues.push(-row);
        row += 1;
      });
      return {
        id,
        name,
        type: "gantt",
        data: ganttSeriesDataFromArrays(starts, ends, rowValues),
      };
    }),
    {
      title: "Project plan",
      xAxisLabel: "Date",
      yAxisLabel: "Task",
      xScale: WORK_WEEK_SCALE,
      yAxisTicks: createCategoryTicks(PROJECT_TASK_NAMES, rows),
      yAxisFormatter: createCategoryFormatter(PROJECT_TASK_NAMES, rows),
    },
  );
}
