"""
Sankey diagrams of flows, summed on the server as they tick.

`grid_sankey` is a power grid whose flows rise and fall five times a second:
every link swings around its own level, out of step with the others, and
wind swings past zero, so it leaves in calm spells and comes back.
`orders_sankey` follows orders from the channel they arrive on, through the
venue they are sent to, to how they end, from a table that grows ten times
a second, so bands widen and narrow as flows move. Each order is two rows,
one per step, so both steps share the same columns. `venues_sankey` counts
the orders from each channel to each venue instead. `budget_sankey` sums a
million rows of spending over a hundred departments and their projects,
drawing the largest two hundred links, so only they are sent to the
browser.

Run it in a Deephaven server with the plugin installed, such as with
``exec(open("examples/sankey_flows.py").read())``.
"""

from deephaven import dtypes, empty_table, merge, new_table, time_table
from deephaven.column import double_col, string_col
import deephaven_plugin_gigaplot as gp

# A clock that ticks five times a second, as a table of one row
clock = time_table("PT0.2s").last_by()

GRID = [
    # From, to, level, swing as a fraction of the level, and phase
    ("Gas", "Grid", 300, 0.3, 0.0),
    ("Nuclear", "Grid", 250, 0.05, 1.0),
    # Wind drops out in calm spells. Its node only links to the grid, so the
    # other nodes keep their columns while it is gone
    ("Wind", "Grid", 180, 1.3, 2.0),
    ("Solar", "Grid", 120, 0.9, 3.0),
    ("Solar", "Battery", 60, 0.9, 3.0),
    ("Battery", "Grid", 50, 0.8, 0.0),
    ("Grid", "Homes", 320, 0.4, 4.0),
    ("Grid", "Industry", 280, 0.2, 5.0),
    ("Grid", "Offices", 180, 0.5, 4.5),
    ("Grid", "Transport", 90, 0.6, 1.5),
    ("Grid", "Losses", 60, 0.2, 0.5),
]

grid_links = new_table(
    [
        string_col("From", [link[0] for link in GRID]),
        string_col("To", [link[1] for link in GRID]),
        double_col("Level", [link[2] for link in GRID]),
        double_col("Swing", [link[3] for link in GRID]),
        double_col("Phase", [link[4] for link in GRID]),
    ]
)

# Every link takes the clock's time, so they all change on each tick. Links
# that swing past zero are left out until they come back.
grid = grid_links.join(clock, on=[]).update_view(
    "MW = Level * (1 + Swing * Math.sin(Phase + epochMillis(Timestamp) / 1500.0))"
)

grid_sankey = gp.sankey(
    grid, source="From", target="To", value="MW", title="Power grid"
)

# Java arrays, which formulas can index
CHANNELS = dtypes.array(dtypes.string, ["Web", "Mobile", "API", "Desk"])
VENUES = dtypes.array(dtypes.string, ["NYSE", "Nasdaq", "CBOE", "IEX", "Dark pool"])
OUTCOMES = dtypes.array(dtypes.string, ["Filled", "Partial", "Cancelled"])

orders = time_table("PT0.1s").update(
    [
        # The desk opens after a minute
        "Channel = CHANNELS[(int) (ii % (ii < 600 ? 3 : 4))]",
        "Venue = VENUES[(int) ((ii * 7919) % VENUES.length)]",
        "Outcome = OUTCOMES[(int) ((ii * 104729) % 10 < 7 ? 0 : (ii * 104729) % 10 < 9 ? 1 : 2)]",
        "Shares = 100 * (1 + (int) ((ii * 31) % 20))",
    ]
)

steps = merge(
    [
        orders.view(["From = Channel", "To = Venue", "Shares"]),
        orders.view(["From = Venue", "To = Outcome", "Shares"]),
    ]
)

orders_sankey = gp.sankey(
    steps,
    source="From",
    target="To",
    value="Shares",
    labels={"Shares": "Shares"},
    title="Order flow",
)

venues_sankey = gp.sankey(
    orders, source="Channel", target="Venue", node_align="left", title="Orders"
)

spending = empty_table(1_000_000).update(
    [
        "Department = `Dept ` + (int) ((ii * 7919) % 100)",
        "Project = `Project ` + (int) ((ii * 104729) % 1_000)",
        "Amount = 1 + (ii * 31) % 997",
    ]
)

budget = merge(
    [
        spending.view(["From = `Budget`", "To = Department", "Amount"]),
        spending.view(["From = Department", "To = Project", "Amount"]),
    ]
)

budget_sankey = gp.sankey(
    budget,
    source="From",
    target="To",
    value="Amount",
    max_links=200,
    node_padding=2,
    title="Spending",
)
