"""
A construction schedule a million rows long, plotted as a gantt chart that
opens on its first rows and scrolls down, like a project scheduling tool.

Each level of a portfolio of buildings is a summary row, then six trades, each
a summary row over nine tasks, one task per row. Levels start an hour of work
apart, so the schedule runs down and to the right for years. Times count only
working hours, 8:00 to 17:00 on weekdays, and the x axis leaves the rest out.

Run it in the console of a Deephaven server with the plugin installed. Scroll
down through the rows, scroll with shift or drag to move in time, and zoom
with ctrl or cmd. Double click to see the whole schedule.
"""

from deephaven import agg, empty_table
from deephaven.time import to_j_instant
import deephaven_plugin_gigaplot as gp

ROW_COUNT = 1_000_000

TRADES = ["Sitework", "Foundations", "Structural steel", "Framing", "Finishes", "Commissioning"]
# Working days after its level starts that each trade starts
TRADE_OFFSET_DAYS = [0, 1, 2, 3, 5, 7]
# Six task names per trade, picked from at random for each task
TASK_NAMES = [
    ["Clear site", "Rough grade", "Install drainage", "Compact subgrade", "Clear site", "Rough grade"],
    ["Excavate footings", "Place footing rebar", "Pour footings", "Strip footing forms", "Backfill foundations", "Pour footings"],
    ["Erect columns", "Erect beams", "Install metal deck", "Bolt up", "Erect beams", "Install metal deck"],
    ["Lay out walls", "Frame exterior walls", "Frame interior walls", "Set door frames", "Install backing", "Inspect framing"],
    ["Hang drywall", "Prime walls", "Paint walls", "Install ceilings", "Lay flooring", "Install casework"],
    ["Start air systems", "Balance water systems", "Verify controls", "Test life safety", "Complete performance tests", "Train operators"],
]
# Summaries in grey, and each trade in a color of the Deephaven dark theme
COLORS = {
    "Summary": "#8f8f8f",
    "Sitework": "#74d6e1",
    "Foundations": "#9bd96c",
    "Structural steel": "#fad459",
    "Framing": "#cac1fe",
    "Finishes": "#fa8648",
    "Commissioning": "#f85e85",
}
TASKS_PER_TRADE = 9
ROWS_PER_TRADE = 1 + TASKS_PER_TRADE
ROWS_PER_LEVEL = 1 + len(TRADES) * ROWS_PER_TRADE

# The first working moment, a Monday at 8:00, and the length of a working day
WORK_START = to_j_instant("2026-01-05T08:00:00 UTC")
WORK_DAY = 9 * 3_600_000_000_000


def java_strings(values):
    return "new String[]{" + ", ".join(f"`{value}`" for value in values) + "}"


def clock_time(working):
    """A formula for the Instant a number of working nanoseconds in."""
    day = f"Math.floorDiv({working}, WORK_DAY)"
    return (
        f"WORK_START + (Math.floorDiv({day}, 5L) * 7L + Math.floorMod({day}, 5L)) * DAY"
        f" + Math.floorMod({working}, WORK_DAY)"
    )


rows = empty_table(ROW_COUNT).update(
    [
        "Id = ii",
        f"Level = Math.floorDiv(ii, {ROWS_PER_LEVEL}L)",
        f"K = (int) Math.floorMod(ii, {ROWS_PER_LEVEL}L)",
        f"Trade = K == 0 ? 0 : Math.floorDiv(K - 1, {ROWS_PER_TRADE})",
        f"Slot = K == 0 ? 0 : Math.floorMod(K - 1, {ROWS_PER_TRADE})",
        "Hash = Math.floorMod(ii * 2654435761L, 1000003L)",
        f"Kind = K == 0 || Slot == 0 ? `Summary` : {java_strings(TRADES)}[Trade]",
        f"Task = {java_strings([name for names in TASK_NAMES for name in names])}[Trade * 6 + (int) Math.floorMod(Hash, 6L)]",
        f"Label = K == 0 ? `Level ` + (Level + 1) : Slot == 0 ? `Level ` + (Level + 1) + ` · ` + {java_strings(TRADES)}[Trade] : Task",
        # In working nanoseconds: levels start an hour apart, trades some days
        # into their level, and tasks an hour or two after each other
        "LevelStart = Level * HOUR",
        f"TradeStart = LevelStart + new long[]{{{', '.join(f'{d}L' for d in TRADE_OFFSET_DAYS)}}}[Trade] * WORK_DAY",
        "TaskStart = TradeStart + (Slot - 1) * HOUR + Math.floorMod(Hash, 3L) * HOUR",
        "TaskEnd = TaskStart + (4L + Math.floorMod(Math.floorDiv(Hash, 7L), 80L)) * HOUR",
    ]
)

# Summaries span their tasks
tasks = rows.where("K > 0 && Slot > 0")
trade_ends = tasks.agg_by([agg.max_("TradeEnd = TaskEnd")], by=["Level", "Trade"])
level_ends = tasks.agg_by([agg.max_("LevelEnd = TaskEnd")], by=["Level"])

schedule = (
    rows.natural_join(trade_ends, on=["Level", "Trade"], joins=["TradeEnd"])
    .natural_join(level_ends, on=["Level"], joins=["LevelEnd"])
    .update(
        [
            "WorkStart = K == 0 ? LevelStart : Slot == 0 ? TradeStart : TaskStart",
            "WorkEnd = K == 0 ? LevelEnd : Slot == 0 ? TradeEnd : TaskEnd",
            f"Start = {clock_time('WorkStart')}",
            f"End = {clock_time('WorkEnd')}",
        ]
    )
    .view(["Id", "Label", "Kind", "Start", "End"])
)

schedule_plot = gp.gantt(
    schedule,
    x_start="Start",
    x_end="End",
    y="Id",
    y_label="Label",
    by="Kind",
    title=f"Construction schedule: {ROW_COUNT:,} rows",
    y_title="",
    bar_labels=True,
    bar_height={"Summary": 0.3},
    color_discrete_map=COLORS,
    visible_rows=30,
    visible_span="P21D",
    wheel="pan",
    x_scale=gp.calendar_scale(time_zone="UTC", sessions=[("08:00", "17:00")]),
)
