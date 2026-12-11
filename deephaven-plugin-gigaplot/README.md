# deephaven-plugin-gigaplot

A Deephaven element plugin that plots tables with [gigaplot](../packages/gigaplot), generated from the element template in [deephaven-plugins](https://github.com/deephaven/deephaven-plugins).

> [!WARNING]
> This plugin is experimental. It is not published yet, and its Python API may change without notice.

Plots draw with WebGPU, follow ticking tables as they update, and downsample tables of tens of millions of rows on the server, so the browser only receives what fits on screen. See [Using the Plugin](#using-the-plugin) to get started.

![The gigaplot showcase dashboard in Deephaven: live candles, 50 million row lines, a 6 million point galaxy, stacked areas, market hours, and 3D plots](./_assets/showcase-dashboard.png)

## Plugin Structure

The `src` directory contains the Python and JavaScript code for the plugin.  
Within the `src` directory, the deephaven_plugin_gigaplot directory contains the Python code, and the `js` directory contains the JavaScript code.

The Python files have the following structure:  
`gigaplot.py` defines the `line`, `scatter`, `area`, `ohlc`, `candlestick`, and `gantt` plots, and `layer`, which draws them together. Each is a `Plot` of layers, which renders the element that maps to the `GigaplotView` React element. For each layer, it holds the viewport as state and downsamples the layer's table for it. It also defines `scatter3d` and `line3d`, which send the whole table, since 3D plots are not downsampled.  
`downsample.py` turns a table into a smaller table that draws the same at a given viewport and resolution.  
`scales.py` defines the axis scales, such as `log_scale` and `calendar_scale`, and the formulas the server bins by.  
`register.py` registers the plugin with Deephaven.

The JavaScript files have the following structure:  
`GigaplotPlugin.ts` registers the plugin with Deephaven. Its `mapping` keys must match the element names in `gigaplot.py`.  
`GigaplotView.tsx` renders a 2D plot with `LayeredGigaplotView.tsx`, and fetches the table of a 3D plot and renders a gigaplot `Plot3D`.  
`LayeredGigaplotView.tsx` makes a `TableDataSource` per layer, fetches the tables passed from Python into them, and renders a gigaplot `Plot` of them all, through gigaplot's `LayeredDataSource`.  
`TableDataSource.ts` is a gigaplot data source that subscribes to the table and replaces every series on each update. When downsampling, it asks Python for a new table as the plot zooms, pans, and resizes, and swaps it in once it has data.  
`downsampleParams.ts` turns a viewport and plot size into the params sent to Python.  
`DownsamplingIndicator.tsx` is the status shown while a downsampled table is loading.

The JS package is a member of the npm workspace at the repository root, which is how it resolves `gigaplot`. Run `npm install` from the repository root, not from `src/js`. The bundle is built from the gigaplot source, so gigaplot does not need to be built first.

## Using plugin_builder.py

The `plugin_builder.py` script is the recommended way to build the plugin.
See [Building the Plugin](#building-the-plugin) for more information if you want to build the plugin manually instead.

To use `plugin_builder.py`, first set up your Python environment and install the required packages.  
To build the plugin, you will need `npm` and `python` installed, as well as the `build` package for Python.
`nvm` is also strongly recommended, and an `.nvmrc` file is included in the project.
The script uses `watchdog` and `deephaven-server` for `--watch` mode and `--server` mode, respectively.

```sh
# From the repository root
npm install
cd deephaven-plugin-gigaplot
python3.12 -m venv .venv
source .venv/bin/activate
pip install --upgrade -r requirements.txt
pip install deephaven-server watchdog click
```

First, run an initial install of the plugin:
This builds and installs the full plugin, including the JavaScript code.

```sh
python plugin_builder.py --install --js
```

After this, more advanced options can be used.
For example, if only iterating on the plugins with no version bumps, use the `--reinstall` flag for faster builds.
This adds `--force-reinstall --no-deps` to the `pip install` command.

```sh
python plugin_builder.py --reinstall --js
```

If only the Python code has changed, the `--js` flag can be omitted.

```sh
python plugin_builder.py --reinstall
```

Additional especially useful flags are `--watch` and `--server`.
`--watch` will watch the Python and JavaScript files for changes and rebuild the plugin when they are modified.
`--server` will start the Deephaven server with the plugin installed.
Taken in combination with `--reinstall` and `--js`, this command will rebuild and restart the server when changes are made to the plugin.

```sh
python plugin_builder.py --reinstall --js --watch --server
```

If interested in passing args to the server, the `--server-arg` flag can be used as well
Check `deephaven server --help` for more information on the available arguments.

```sh
python plugin_builder.py --reinstall --js --watch --server --server-arg --port=9999
```

See [Using the Plugin](#using-the-plugin) for more information on how to use the plugin.

## Manually Building the Plugin

To build the plugin, you will need `npm` and `python` installed, as well as the `build` package for Python.
`nvm` is also strongly recommended, and an `.nvmrc` file is included in the project.
The python venv can be created and the recommended packages installed with the following commands:

```sh
cd deephaven-plugin-gigaplot
python -m venv .venv
source .venv/bin/activate
pip install --upgrade -r requirements.txt
```

Build the JavaScript plugin from the `src/js` directory, after running `npm install` from the repository root:

```sh
cd src/js
npm run build
```

Then, build the Python plugin from the top-level directory:

```sh
cd ../..
python -m build --wheel
```

The built wheel file will be located in the `dist` directory.

If you modify the JavaScript code, remove the `build` and `dist` directories before rebuilding the wheel:

```sh
rm -rf build dist
```

## Installing the Plugin

The plugin can be installed into a Deephaven instance with `pip install <wheel file>`.
The wheel file is stored in the `dist` directory after building the plugin.
Exactly how this is done will depend on how you are running Deephaven.
If using the venv created above, the plugin and server can be created with the following commands:

```sh
pip install deephaven-server
pip install dist/deephaven_plugin_gigaplot-0.0.1.dev0-py3-none-any.whl
deephaven server
```

See the [plug-in documentation](https://deephaven.io/core/docs/how-to-guides/use-plugins/) for more information.

## Using the Plugin

Once the Deephaven server is running, the plugin should be available to use.

```python
from deephaven import time_table
import deephaven_plugin_gigaplot as gp

ticking = time_table("PT0.1s").update(["X = ii", "Sin = Math.sin(ii / 20.0)", "Cos = Math.cos(ii / 20.0)"])

line_plot = gp.line(ticking, x="X", y=["Sin", "Cos"], title="Waves")
scatter_plot = gp.scatter(ticking, x="Sin", y="Cos")
```

In Code Studio, each plot opens in a panel of its own and updates as its table ticks:

![A ticking price with fast and slow moving averages plotted in Deephaven's Code Studio, below the Python that made it and beside the table it plots](./_assets/code-studio.png)

For a tour of everything below in one `deephaven.ui` dashboard, with live markets, tens of millions of rows, scales, and 3D, run [examples/showcase_dashboard.py](examples/showcase_dashboard.py), such as with `exec(open("examples/showcase_dashboard.py").read())`. It needs several GB of heap, such as `-Xmx8g`. To compare, [examples/showcase_plotly.py](examples/showcase_plotly.py) draws the same dashboard with `deephaven.plot.express`.

![The showcase dashboard with other tabs open: a 6 million point galaxy, the Lorenz attractor in 3D, venue share as a percent stacked area, and growth on a log axis](./_assets/showcase-dashboard-tabs.png)

There is a function per plot type, like `deephaven.plot.express`: `gp.line`, `gp.scatter`, `gp.area`, `gp.ohlc`, `gp.candlestick`, `gp.gantt`, and `gp.choropleth`, in 3D `gp.scatter3d` and `gp.line3d`, `gp.pie`, and `gp.sankey`. They share the options below, except where [3D plots](#3d-plots), [pie charts](#pie-charts), and [Sankey diagrams](#sankey-diagrams) say otherwise. 2D plots also take `x_scale` and `y_scale`, for [market hours and other scales](#market-hours-and-other-scales), and `x_axis` and `y_axis`, to [layer them](#layers-and-twin-axes) with `gp.layer`.

Numeric and `Instant` columns are supported.
`Instant` values keep full nanosecond precision, and their axis is labelled with dates in the time zone and date time format from your workspace settings, including any format rule for the column. The labels show more fractional seconds when you zoom in far enough to need them.
Line series expect the table to be sorted by `x`.
Axes are titled with the column names by default. Pass `x_title` or `y_title` to change a title, or an empty string to hide it. With several `y` columns the y axis has no default title, since the legend names each series.
Plots use the active Deephaven theme, including custom themes, and update when the theme is switched.

Hovering a line plot shows every series' value at the x under the cursor, in a tooltip box with markers on the points. Scatter series show a point's values when the cursor is over it. `Instant` values are shown as dates, formatted like the axis. Pass `tooltip` to choose what is drawn: `False` for nothing, or a list of `"box"`, `"markers"`, `"guides"` (dashed lines from the points to the axes), `"x_axis_label"` (the hovered x labelled on the x axis), and `"y_axis_labels"` (each hovered value labelled on the y axis in its series' color).

```python
# Values labelled on the axes instead of in a box
axis_hover_plot = gp.line(
    ticking, x="X", y=["Sin", "Cos"], tooltip=["markers", "guides", "x_axis_label", "y_axis_labels"]
)
```

### Multiple series

Each column in `y` is plotted as its own series against the shared `x` column. Series are named after their columns in the legend and take their colors from the theme colorway in order. Every series in a plot has the same type.
The legend is drawn across the top of the plot by default. Pass `legend_position="right"` to list the series in a column beside the plot instead, so it never covers the data.

```python
from deephaven import empty_table, time_table
from deephaven.updateby import cum_sum, rolling_avg_tick
import deephaven_plugin_gigaplot as gp

# A ticking price with a fast and a slow moving average
prices = (
    time_table("PT0.1s")
    .update("Change = randomGaussian(0.0, 0.5)")
    .update_by(cum_sum("Walk = Change"))
    .update("Price = 100.0 + Walk")
    .update_by(
        [
            rolling_avg_tick("Fast = Price", rev_ticks=20),
            rolling_avg_tick("Slow = Price", rev_ticks=100),
        ]
    )
)
averages_plot = gp.line(
    prices, x="Timestamp", y=["Price", "Fast", "Slow"], title="Moving averages", x_title="Time", y_title="Price"
)

# Three noisy sensors measuring the same input, as scatter series
readings = empty_table(1_000_000).update(
    [
        "Input = random() * 100.0",
        "SensorA = Input * 0.5 + randomGaussian(0.0, 2.0)",
        "SensorB = Input * 0.8 + randomGaussian(10.0, 5.0)",
        "SensorC = 40.0 + randomGaussian(0.0, 8.0)",
    ]
)
sensors_plot = gp.scatter(readings, x="Input", y=["SensorA", "SensorB", "SensorC"], title="Sensors")
```

Data in long format, with one row per key, needs one column per series. Filter each key and join it on `x`:

```python
# One row per symbol per minute
ticks = (
    empty_table(3 * 500_000)
    .update(
        [
            "Sym = ii % 3 == 0 ? `AAPL` : ii % 3 == 1 ? `MSFT` : `GOOG`",
            "Timestamp = '2024-01-01T00:00:00Z' + ((long) (ii / 3)) * MINUTE",
            "Change = randomGaussian(0.0, 0.2)",
        ]
    )
    .update_by(cum_sum("Walk = Change"), by="Sym")
    .update("Price = 100.0 + Walk")
)

syms = ["AAPL", "MSFT", "GOOG"]
by_sym = ticks.where(f"Sym = `{syms[0]}`").view(["Timestamp", f"{syms[0]} = Price"])
for sym in syms[1:]:
    by_sym = by_sym.natural_join(ticks.where(f"Sym = `{sym}`"), on="Timestamp", joins=f"{sym} = Price")

symbols_plot = gp.line(by_sym, x="Timestamp", y=syms, title="Prices by symbol")
```

### Clicks, zooms, and the legend

Click a legend entry to hide its series, and again to show it. Double click an entry to show its series alone, and double click it again to show every series. Hidden series keep their data, so showing them again is instant.

Plots call back into Python, so they can drive other `deephaven.ui` components:

- `on_click` is called when the plot area is clicked, rather than dragged, with a dict of where: `x` and `y` on the first axes, and `points`, what the tooltip shows there. Lines snap to the clicked x, so a click anywhere lists every line's value there, while scatter points, bars, and map regions need the click to be on them. Each point is a dict of its `series`, `layer` (its index in a [`gp.layer`](#layers-and-twin-axes)), `type`, `x`, and `y`, with `open`, `high`, `low`, and `close` for bars, `x_end` and `category` for gantt bars, and `name` and `value` for map regions. Clicks on nothing have no points.
- `on_legend_click` is called when a legend entry is clicked, with a dict of its `series`, `layer`, and whether it was `hidden`. The series is hidden or shown once it returns. Return `False` to keep the series as they are.
- `on_relayout` is called once a zoom, pan, or double click reset settles, with the range each axis shows, as `[min, max]` by axis name: `"x"`, `"y"`, and any others, such as `"y2"`. It is not called as a plot follows a ticking table.

`Instant` values arrive as Java `Instant`s, with every nanosecond. Pies and Sankey diagrams take `on_click` too, and pies `on_legend_click`; see [pie charts](#pie-charts) and [Sankey diagrams](#sankey-diagrams).

```python
from deephaven import ui

@ui.component
def clickable_averages():
    clicked, set_clicked = ui.use_state("Click the plot")
    window, set_window = ui.use_state(None)

    def show_click(event):
        values = ", ".join(f"{point['series']} {point['y']:.2f}" for point in event["points"])
        set_clicked(f"{event['x']}: {values}")

    plot = gp.line(
        prices,
        x="Timestamp",
        y=["Price", "Fast", "Slow"],
        on_click=show_click,
        # Price always stays visible
        on_legend_click=lambda event: event["series"] != "Price",
        on_relayout=lambda ranges: set_window(ranges["x"]),
    )
    return ui.flex(
        ui.text(clicked),
        ui.text(f"Showing {window[0]} to {window[1]}" if window else "Showing everything"),
        plot,
        direction="column",
    )

clickable_plot = clickable_averages()
```

### Animated updates

Pass `animation=True` to any plot, or to `layer`, to move what is drawn to its new place when the table changes rather than jump, or a number for how long it takes, in milliseconds. Points, bars, and areas are paired by row, and move every column they are drawn from, such as a candle's open, high, low, and close, a gantt bar's start and end, or a choropleth region's color. Scatter plots are downsampled in the table's row order so that each point keeps its place as the table ticks. Pie slices are paired by name, and Sankey nodes and links by the names of their ends: what is new grows from nothing, and what is gone shrinks away. Changes that arrive mid flight send points on from where they are, and while the plot follows its data the axes ease to their new ranges too. Zooming, panning, and resizing never animate, and rows appended to a growing table appear in place. Animation is off by default.

```python
from deephaven import empty_table, time_table
import deephaven_plugin_gigaplot as gp

# 200 points whose every value changes once a second
clock = time_table("PT1s").update("K = 1").last_by("K")
waves = (
    empty_table(200)
    .update(["K = 1", "X = (double) i"])
    .natural_join(clock, "K", "Timestamp")
    .update(
        [
            "T = epochMillis(Timestamp) / 1000.0",
            "Y = Math.sin(X * 0.05 + T) * (2 + Math.sin(T * 0.7))",
            "Z = Math.cos(X * 0.13 - T) * 2",
        ]
    )
)
wave_plot = gp.line(waves, x="X", y="Y", title="Wave", animation=True)
orbit_plot = gp.scatter(waves, x="Y", y="Z", title="Orbit", animation=600)
```

### Area plots

`gp.area` fills each `y` column down to zero, with its line along the top. Like `dx.area` in `deephaven.plot.express`, several columns are stacked, each on top of the one before it, so the top area shows their total. Missing values count as zero. Hovering lists each column's own value, not the total. The table should be sorted by `x`.

Pass `groupnorm="percent"` to show each column as a percent of the total at each x, or `"fraction"` for a fraction of 1. Pass `stacked=False` to fill every column down to zero instead, overlapping each other.

```python
from deephaven import empty_table
import deephaven_plugin_gigaplot as gp

# One row per minute for a week
traffic = empty_table(7 * 1440).update(
    [
        "Timestamp = '2024-01-01T00:00:00Z' + ii * MINUTE",
        "Web = 50 + 30 * Math.sin(ii / 1440.0 * 2 * Math.PI) + randomGaussian(0.0, 5.0)",
        "Mobile = 80 + 40 * Math.sin(ii / 1440.0 * 2 * Math.PI + 1) + randomGaussian(0.0, 5.0)",
        "Api = 20 + randomGaussian(0.0, 2.0)",
    ]
)
stacked_plot = gp.area(traffic, x="Timestamp", y=["Web", "Mobile", "Api"], title="Requests")
share_plot = gp.area(traffic, x="Timestamp", y=["Web", "Mobile", "Api"], groupnorm="percent", title="Share")
overlap_plot = gp.area(traffic, x="Timestamp", y=["Web", "Mobile"], stacked=False)
```

By default an area is its line color, half transparent. Pass `fill` to change it: a CSS color, or a gradient from `gp.linear_gradient`, for every area, or a list with one per `y` column, where `None` keeps the default.

A gradient blends between its stops from the top of the plot to the bottom, or from left to right with `direction="horizontal"`. A stop is a CSS color, or a dict with any of `offset`, `color`, and `opacity`. A stop without a `color` uses the series color, and stops without an `offset` are spaced evenly. With `units="data"`, offsets are values on the axis instead, so the gradient moves with the data. Colors blend without premultiplying alpha, so fade out with `{"opacity": 0}` rather than `"transparent"`, which greys the color on the way.

```python
# The series color fading out towards the bottom of the plot
faded_plot = gp.area(
    traffic, x="Timestamp", y="Web", fill=gp.linear_gradient([{"opacity": 0.8}, {"opacity": 0}])
)

# Green above zero and red below, with a hard edge at zero
change = traffic.update("Change = Web - 50")
change_plot = gp.area(
    change,
    x="Timestamp",
    y="Change",
    fill=gp.linear_gradient(
        [{"offset": 0, "color": "#f85e85", "opacity": 0.6}, {"offset": 0, "color": "#9bd96c", "opacity": 0.6}],
        units="data",
    ),
)
```

### OHLC and candlestick plots

`gp.ohlc` and `gp.candlestick` plot price bars from `open`, `high`, `low`, and `close` columns. An OHLC bar is a line from the low to the high, with a tick to the left at the open and to the right at the close. A candlestick has a body from the open to the close instead. Bars that close below their open are drawn in the theme's decreasing color, and the rest in its increasing color. The table should be sorted by `x`.

```python
from deephaven import agg, empty_table
from deephaven.updateby import cum_sum
import deephaven_plugin_gigaplot as gp

# One second ticks for a week, resampled into one minute bars
ticks = (
    empty_table(7 * 24 * 60 * 60)
    .update(["Timestamp = '2024-01-01T00:00:00Z' + ii * SECOND", "Change = randomGaussian(0.0, 0.02)"])
    .update_by(cum_sum("Walk = Change"))
    .update("Price = 100.0 + Walk")
)
bars = ticks.update_view("Minute = lowerBin(Timestamp, MINUTE)").agg_by(
    [agg.first("Open = Price"), agg.max_("High = Price"), agg.min_("Low = Price"), agg.last("Close = Price")],
    by="Minute",
)

ohlc_plot = gp.ohlc(bars, x="Minute", open="Open", high="High", low="Low", close="Close", title="One minute bars")
candles_plot = gp.candlestick(bars.tail(120), x="Minute", open="Open", high="High", low="Low", close="Close")
```

Hovering snaps to the bar under the cursor and lists its open, high, low, and close. The y axis has no title by default; pass `y_title` to add one.

Pass a list of columns to each of `open`, `high`, `low`, and `close` to plot several series, one per index. A series is named after its close column.

The same column can fill several roles. Passing a raw price column as all four plots each row as a flat bar, and wherever rows are combined, the bar shows their range:

```python
ticks_plot = gp.candlestick(ticks, x="Timestamp", open="Price", high="Price", low="Price", close="Price")
```

When there are more bars than fit, neighbouring bars are combined into longer periods, so bars stay 4 to 8 pixels apart: each combined bar has the first open, the highest high, the lowest low, and the last close of the bars it covers. Zoom in and the original bars come back.

### Gantt plots

`gp.gantt` plots each row of a table as a bar from `x_start` to `x_end`, in a row for its `y` category, like `dx.timeline`: the tasks of a project, or the jobs on a cluster's machines. Categories are rows from the top down in the order they first appear, and labelled with their values. Pass `by` to split the bars into a series per value of a column, each in its own color. Rows can be in any order, a null end draws a milestone at the start, and the columns can be numbers or `Instant`s.

```python
from deephaven import empty_table, time_table
import deephaven_plugin_gigaplot as gp

tasks = empty_table(6).update([
    "Task = new String[]{`Kickoff`, `Design`, `API`, `Client`, `Tests`, `Launch`}[i]",
    "Phase = new String[]{`Plan`, `Design`, `Build`, `Build`, `Test`, `Launch`}[i]",
    "Start = '2026-03-02T00:00:00Z' + new long[]{0, 1, 6, 9, 14, 20}[i] * DAY",
    "End = Start + new long[]{1, 5, 8, 9, 6, 1}[i] * DAY",
])
plan_plot = gp.gantt(tasks, x_start="Start", x_end="End", y="Task", by="Phase", title="Project plan")

# A million jobs on 3,000 machines, two weeks of an hour each
jobs = empty_table(1_000_000).update([
    "Machine = `node-` + (ii % 3000)",
    "Start = '2026-03-02T00:00:00Z' + (long) (ii / 3000) * HOUR + (ii * 7919 % 900) * SECOND",
    "End = Start + (5 + ii * 104729 % 50) * MINUTE",
    "Kind = (ii % 37 == 0) ? `Failed` : `Done`",
])
jobs_plot = gp.gantt(jobs, x_start="Start", x_end="End", y="Machine", by="Kind")

# Ticking: bars appear as rows arrive
live = time_table("PT0.1s").update([
    "Machine = `worker-` + (ii % 40)",
    "End = Timestamp + (200 + ii * 37 % 1500) * MILLI",
])
live_plot = gp.gantt(live, x_start="Timestamp", x_end="End", y="Machine")
```

Hovering a bar outlines it and lists its category, start, and end. Downsampling merges the bars each pixel row covers, so a plot of millions of bars sends only what fits on screen, and zooming in brings the bars back. Each gantt plot numbers its own rows, so gantt plots layered with `gp.layer` should each draw against a y axis of their own.

For a bar per row, like a project schedule, pass a unique key as `y` and the names to show as `y_label`, since names can repeat, and `bar_labels=True` to label each bar beside its end. `visible_rows` and `visible_span` open the plot on its first rows and the start of its time, and `wheel="pan"` scrolls down through the rows, and across with shift, while ctrl or cmd zooms. `bar_height` and `color_discrete_map` take a value, or a dict by value of `by`, such as thin grey summary rows. Only the labels of the rows around those in view are sent to the browser, so a schedule can have millions of rows. [examples/gantt_schedule.py](examples/gantt_schedule.py) builds a million row construction schedule this way:

```python
schedule_plot = gp.gantt(
    schedule, x_start="Start", x_end="End", y="Id", y_label="Label", by="Kind",
    bar_labels=True, bar_height={"Summary": 0.3}, color_discrete_map={"Summary": "#8f8f8f"},
    visible_rows=30, visible_span="P21D", wheel="pan",
    x_scale=gp.calendar_scale(time_zone="UTC", sessions=[("08:00", "17:00")]),
)
```

### Choropleth maps

`gp.choropleth` colors the regions of a GeoJSON map by a value from each row of a table, like plotly's `px.choropleth`. Rows are matched to features by the id in their `locations` column, read from each feature's `id`, or a property named by `feature_id_key`, such as `"properties.ISO_A3"`. `geojson` is a dict or JSON text, sent to the browser once, or a URL, which the browser fetches. A color bar beside the map shows what the colors mean, and hovering a region outlines it and lists its name, from `name_key`, and value.

```python
from deephaven import read_csv, time_table
import deephaven_plugin_gigaplot as gp

COUNTIES = "https://raw.githubusercontent.com/plotly/datasets/master/geojson-counties-fips.json"

# FIPS codes are five digits, with leading zeros, as the GeoJSON's ids are
unemployment = read_csv("https://raw.githubusercontent.com/plotly/datasets/master/fips-unemp-16.csv").update(
    "Fips = String.format(`%05d`, fips)"
)
county_plot = gp.choropleth(
    unemployment, locations="Fips", color="unemp", geojson=COUNTIES,
    name_key="NAME", range_color=(0, 12), title="Unemployment, 2016",
)

# Ticking: every county recolors twice a second
live_rates = unemployment.join(time_table("PT0.5s").last_by()).update(
    "Rate = unemp * (1 + 0.2 * Math.sin(epochMillis(Timestamp) / 1000.0 + fips % 17))"
)
live_county_plot = gp.choropleth(live_rates, locations="Fips", color="Rate", geojson=COUNTIES, range_color=(0, 12))

# Cities over the map, on the same axes
cities = read_csv("https://raw.githubusercontent.com/plotly/datasets/master/us-cities-top-1k.csv")
layered_plot = gp.layer(
    gp.choropleth(unemployment, locations="Fips", color="unemp", geojson=COUNTIES, range_color=(0, 12)),
    gp.scatter(cities, x="lon", y="lat"),
)
```

[examples/choropleth_world.py](examples/choropleth_world.py) colors Natural Earth's most detailed countries by life expectancy, from plotly's gapminder data, and steps through the years from 1952 every second. The browser fetches the 13 MB of outlines itself, and the plot shows it is loading until they arrive.

The outlines are triangulated and uploaded to the GPU once, and a ticking table only recolors them. Maps of more than a quarter of a million vertices, or fifty thousand regions, are downsampled in the browser, where the outlines are: outlines are simplified to the pixel without opening cracks between neighbours, and regions too small to see merge into cells of about a pixel, colored by their mean, so a map of tens of thousands of detailed regions stays quick, and zooming in brings the detail back. The whole table is sent to the browser, a row per region.

By default longitude and latitude are placed on a Mercator `y_scale`, `gp.mercator_scale()`, as web maps are, and regions that cross the antimeridian, such as the east of Russia, are joined across it. Pass `projection="equirectangular"` for latitude straight up, or `None` for GeoJSON in other units, such as a floor plan. Either way the map keeps its shape as the panel is resized. `color_scale` takes a list of CSS colors from the lowest value to the highest, Plasma by default, and `range_color` fixes the values its ends stand for, so colors hold still as a ticking table's extremes move. `border_color` and `border_width` style the outlines.

### Layers and twin axes

`gp.layer` draws 2D plots on top of each other, bottom first. Each plot keeps its own table, type, and downsampling, so the tables can differ, and a line can be drawn over a scatter, or volume under candles. Plots name the axes they are drawn against with `x_axis` and `y_axis`, and plots naming the same axis share it:

- `"left"` and `"bottom"`, the defaults, are the first y and x axes, named `"y"` and `"x"`.
- `"right"` is a second y axis on the right, named `"y2"`, and `"top"` a second x axis along the top, named `"x2"`.
- Any other string names an axis of your own, which is drawn on the right, or along the top, after the others there.
- `gp.axis(side=..., title=..., scale=...)` is an axis of its own, with those settings. Pass the same one to several plots to share it.

Zooming and panning move every axis together, and double clicking takes each back to its own data. Scrolling over an axis zooms it alone, and dragging with shift held zooms to the box drawn. Hovering lists every layer's values, each in the units of its axis, and labels them on the axes they are drawn against.

```python
from deephaven import agg, empty_table
from deephaven.updateby import cum_sum
import deephaven_plugin_gigaplot as gp

def session(start):
    """A random walk with one tick per second, for a six hour session from `start`."""
    return (
        empty_table(6 * 60 * 60)
        .update([f"Timestamp = '{start}' + ii * SECOND", "Change = randomGaussian(0.0, 0.02)", "Size = randomInt(1, 500)"])
        .update_by(cum_sum("Walk = Change"))
        .update("Price = 100.0 + Walk")
    )


ticks = session("2024-01-02T09:30:00 ET")
bars = ticks.update_view("Minute = lowerBin(Timestamp, MINUTE)").agg_by(
    [agg.first("Open = Price"), agg.max_("High = Price"), agg.min_("Low = Price"), agg.last("Close = Price"), agg.sum_("Volume = Size")],
    by="Minute",
)
trades = ticks.where("ii % 97 == 0")

# Two plots on the same axes: trades over every tick
trades_plot = gp.layer(
    gp.line(ticks, x="Timestamp", y="Price"),
    gp.scatter(trades, x="Timestamp", y="Price"),
    title="Trades",
)

# Candles priced on the left, and volume on the right
volume_plot = gp.layer(
    gp.area(bars, x="Minute", y="Volume", y_axis="right", y_title="Volume", fill=gp.linear_gradient([{"opacity": 0.4}, {"opacity": 0}])),
    gp.candlestick(bars, x="Minute", open="Open", high="High", low="Low", close="Close", y_title="Price"),
)

# Today along the bottom, and the same session a week earlier along the top
earlier = session("2023-12-26T09:30:00 ET")
compare_plot = gp.layer(
    gp.line(ticks, x="Timestamp", y="Price", x_title="Today"),
    gp.line(earlier, x="Timestamp", y="Price", x_axis="top", x_title="A week ago"),
)
```

Axis settings come from the plots on the axis, the first one to set a title or scale giving it to the axis. Plots on one axis cannot give it different scales. To set an axis directly, or configure axes by name, pass `x_axes` or `y_axes` to `gp.layer`:

```python
three_axes_plot = gp.layer(
    gp.line(bars, x="Minute", y="Close"),
    gp.area(bars, x="Minute", y="Volume", y_axis="volume"),
    gp.line(bars.update_view("Range = High - Low"), x="Minute", y="Range", y_axis="range"),
    y_axes={
        "volume": gp.axis(side="right", title="Volume", scale="log"),
        "range": gp.axis(side="right", title="Range"),
    },
)
```

`gp.layer` takes `title`, `tooltip`, `legend_position`, and the [event handlers](#clicks-zooms-and-the-legend) too, and otherwise uses the first plot's. A layered plot can be layered again.

### 3D plots

`gp.scatter3d` and `gp.line3d` plot `x`, `y`, and `z` columns in a box the camera orbits. Drag to rotate, scroll to zoom, and double click to reset the camera. Hovering a point, or a vertex of a line, lists its x, y, and z. Lines join their points in table order.

Pass a list of columns to `y` and `z` to plot several series: series `i` is made of `x`, `y[i]`, and `z[i]`, and a single `y` or `z` column is shared by every series. A series is named after its z column, or after its y column when several series share one z column. Pass `color` for one CSS color or one per series, and `size` (`width` for lines) in pixels.

3D data is not downsampled, so the whole table is sent to the client. Filter or `tail` large tables first. The box fits the data, following a ticking table; pass `x_range`, `y_range`, or `z_range` as `(min, max)` to fix an axis instead.

```python
from deephaven import empty_table
import deephaven_plugin_gigaplot as gp

spiral = empty_table(2000).update(["T = ii / 50.0", "X = Math.cos(T) * T", "Y = Math.sin(T) * T", "Z = T"])
spiral_plot = gp.line3d(spiral, x="X", y="Y", z="Z", width=2)

clusters = empty_table(3000).update(
    [
        "X = randomGaussian(ii % 3 * 4.0, 1.0)",
        "Y = randomGaussian(ii % 3 == 1 ? 3.0 : 0.0, 1.0)",
        "Z = randomGaussian(ii % 3 == 2 ? 4.0 : 0.0, 1.0)",
    ]
)
clusters_plot = gp.scatter3d(clusters, x="X", y="Y", z="Z", title="Clusters")
```

`camera` sets where the plot is viewed from: `azimuth`, degrees around the z axis, `elevation`, degrees above the x-y plane, `distance` from the center of the box in half box widths, where below 1 is inside it, and `fov`, the vertical field of view. `point_scaling="perspective"` draws nearer points bigger, `depth_fade` fades farther data, from 0 to 1, and `show_axes=False` hides the box. Together they make a ticking star field, with a camera at the top of the box looking down as the stars stream up past it:

```python
from deephaven import empty_table, time_table
import deephaven_plugin_gigaplot as gp

stars = empty_table(4000).update(["X = Math.random() * 2 - 1", "Y = Math.random() * 2 - 1", "Z0 = Math.random() * 2"])
# One row holding the time, so every star moves on each tick
clock = time_table("PT0.05s").last_by().view("T = epochMillis(Timestamp) / 1000.0")
field = stars.join(clock).update_view("Z = (Z0 + T * 0.4) % 2.0 - 1.0")

star_field = gp.scatter3d(
    field,
    x="X",
    y="Y",
    z="Z",
    color="white",
    size=2,
    camera={"azimuth": -90, "elevation": 90, "distance": 1, "fov": 60},
    show_axes=False,
    point_scaling="perspective",
    depth_fade=1,
    x_range=(-1, 1),
    y_range=(-1, 1),
    z_range=(-1, 1),
)
```

### Pie charts

`gp.pie` shows each category's share of a total, like `dx.pie`. `names` is the column of each row's category, of any type, and `values` the column to sum per category; without `values`, rows are counted. Only positive totals are drawn.

```python
from deephaven import time_table
import deephaven_plugin_gigaplot as gp

trades = time_table("PT0.1s").update(
    ["Exchange = ii % 3 == 0 ? `NYSE` : ii % 3 == 1 ? `Nasdaq` : `CBOE`", "Size = 100 * (1 + ii % 7)"]
)

volume_pie = gp.pie(trades, names="Exchange", values="Size", hole=0.5, text_info="label+percent")
trades_pie = gp.pie(trades, names="Exchange", title="Trades by exchange")
```

Values are summed per category on the server, so the table can have any number of rows, and only the slices are sent to the browser. A ticking table updates the pie live: each category keeps its color as its slice grows, shrinks, and changes place, and new categories take the next color. `max_slices`, 100 by default, keeps only the largest categories, and totals the rest in one more slice labelled `other_label`, `"Other"` by default; pass `None` to draw every category.

Slices are ordered from largest to smallest, as in `dx.pie`; pass `sort=False` to keep the order categories first appear in. `direction` (`"clockwise"` or `"counterclockwise"`) and `rotation`, in degrees from 12 o'clock, place them. `hole` cuts out the middle for a donut, and `opacity` fades the slices. `text_info` picks what is written on slices with room for it: `"label"`, `"value"`, and `"percent"`, joined with `+` as in plotly, or `"none"`. `color_discrete_sequence` and `color_discrete_map` color slices in turn and by category, and `labels` renames the values column in tooltips. Hovering a slice outlines it and lists its value and share. The legend is beside the pie by default; pass `legend_position="overlay"` to list it across the top. Clicking a legend entry hides its slice, and the rest fill the pie, and double clicking one shows it alone. `on_click` is called with a dict of a clicked slice's `series`, `label`, `value`, and `fraction` of the total, and `on_legend_click` with the `label` of a legend entry and whether it was `hidden`; return `False` from it to keep the slices as they are.

See [examples/pie_trades.py](examples/pie_trades.py) for live pies, and a pie of a million rows over ten thousand symbols.

### Sankey diagrams

`gp.sankey` shows flows between categories, like plotly's `go.Sankey`, but from a table of links rather than node indexes. `source` is the column of the category each row flows from and `target` the one it flows to, of any type, and `value` the column to sum per link; without `value`, rows are counted. A value in both columns is the same node, so links chain through it, and steps draw as columns left to right. Only positive totals are drawn, and rows flowing from a category to itself are left out.

```python
from deephaven import merge, time_table
import deephaven_plugin_gigaplot as gp

orders = time_table("PT0.1s").update(
    [
        "Channel = ii % 3 == 0 ? `Web` : ii % 3 == 1 ? `Mobile` : `API`",
        "Venue = ii % 4 < 2 ? `NYSE` : `Nasdaq`",
        "Outcome = ii % 10 < 8 ? `Filled` : `Cancelled`",
        "Shares = 100 * (1 + ii % 7)",
    ]
)

# A row per step, so both steps share the same columns
steps = merge(
    [
        orders.view(["From = Channel", "To = Venue", "Shares"]),
        orders.view(["From = Venue", "To = Outcome", "Shares"]),
    ]
)

flow_sankey = gp.sankey(steps, source="From", target="To", value="Shares", title="Order flow")
venues_sankey = gp.sankey(orders, source="Channel", target="Venue", node_align="left")
```

Values are summed per link on the server, so the table can have any number of rows, and only the links are sent to the browser. A ticking table updates the diagram live: each node keeps its color as it grows, shrinks, and moves, and new nodes take the next color. `max_links`, 1000 by default, keeps only the largest links; pass `None` to draw every link.

Nodes are placed in columns along the longest path to them, each as tall as the larger of what flows in and out of it, and ordered to keep links level. `node_align` picks the column of nodes at the ends: `"justify"`, the default, puts nodes nothing flows out of in the last column, `"left"` and `"right"` push nodes as far toward that side as their links allow, and `"center"` is `"left"` with nodes nothing flows into just before their first target. Links that would close a loop are left out. `node_width` and `node_padding` size nodes and the space between them in pixels, and `link_opacity` fades the links, which take the color of the node they flow from. `color_discrete_sequence` and `color_discrete_map` color nodes in turn and by category, and `labels` renames the values column in tooltips. Hovering a node brings out every link through it and lists what flows in and out, and hovering a link lists its value. `on_click` is called with a dict of what was clicked: its `kind`, `"node"` or `"link"`, and diagram's `series`, and for a node its `label`, `value_in`, and `value_out`, or for a link its `source`, `target`, and `value`.

See [examples/sankey_flows.py](examples/sankey_flows.py) for a power grid whose flows rise and fall several times a second, live order flows, and a Sankey of a million rows of spending over a hundred departments.

### Market hours and other scales

Pass `x_scale` or `y_scale` to change how an axis maps values to positions. The table is downsampled into bins that are even along the scale, so every scale works on large tables too.

`gp.calendar_scale` removes the time between business sessions: nights, weekends, and holidays. The close of each session sits right beside the next open, so 16:00 on Monday runs straight into 09:30 on Tuesday, and Friday's close into Monday's open. Ticks fall on times within sessions when zoomed in, and on the opens of days, weeks, and months as you zoom out. Use a Deephaven business calendar by name or object, such as the bundled `"USNYSE_EXAMPLE"`, or describe the schedule:

```python
from deephaven import time_table
from deephaven.calendar import calendar
from deephaven.updateby import cum_sum
import deephaven_plugin_gigaplot as gp

nyse = calendar("USNYSE_EXAMPLE")

# A minute bar every 20 ms, only during NYSE sessions, with a gap at each open
prices = (
    time_table("PT0.02s")
    .update(
        [
            "Bar = ii",
            "Timestamp = nyse.plusBusinessDays('2026-01-05T09:30:00 ET', (int) (Bar / 390)) + (Bar % 390) * MINUTE",
            "Change = randomGaussian(0.0, 0.05) + (Bar % 390 == 0 ? randomGaussian(0.0, 0.8) : 0.0)",
        ]
    )
    .update_by(cum_sum("Walk = Change"))
    .update("Price = 100.0 + Walk")
)

# Nights, weekends, and holidays are long flat lines in clock time
clock_time = gp.line(prices, x="Timestamp", y="Price", title="Clock time")
# and gone on a business calendar
business_time = gp.line(prices, x="Timestamp", y="Price", title="Business time", x_scale=gp.calendar_scale(nyse))

# The same hours described by hand, with a lunch break and a half day
lunch_time = gp.line(
    prices,
    x="Timestamp",
    y="Price",
    x_scale=gp.calendar_scale(
        time_zone="America/New_York",
        sessions=[("09:30", "12:00"), ("13:00", "16:00")],
        holidays={"2026-01-19": [], "2026-01-20": [("09:30", "13:00")]},
    ),
)
```

`calendar_scale` takes a calendar name or a `deephaven.calendar` business calendar, whose time zone, business hours, weekend, and holidays, including half days, are used. Without one, describe the schedule with `time_zone`, `sessions` (pairs of local `HH:MM` times, several for a lunch break), `business_days` (0 for Sunday to 6 for Saturday), and `holidays` (dates, or a dict of dates to their own sessions for half days). Values outside sessions sit at the next open. Numeric x columns are read as epoch milliseconds.

`gp.breaks_scale` removes ranges of your own choosing, as `(start, end)` pairs of numbers, or of times for an `Instant` column:

```python
lunch_free = gp.line(prices, x="Timestamp", y="Price", x_scale=gp.breaks_scale([("2026-01-05T12:00:00 ET", "2026-01-05T13:00:00 ET")]))
```

The y axis, or a numeric x axis, can be logarithmic, exponential, or a power:

```python
from deephaven import empty_table

growth = empty_table(600).update(["Year = ii / 12.0", "Bonds = 1000 * Math.pow(1.0025, ii)", "Stocks = 1000 * Math.pow(1.006, ii)"])

# Constant growth is a straight line on a log axis. "log" is base 10.
log_plot = gp.line(growth, x="Year", y=["Bonds", "Stocks"], y_scale="log")
# A value v sits at 10 ** v, so a logarithm, such as decibels, is drawn in proportion to what it measures
decibels = growth.update("Bels = Math.log10(Stocks)")
exp_plot = gp.line(decibels, x="Year", y="Bels", y_scale=gp.exp_scale(10))
# A value v sits at v ** 2, so a square root is a straight line
pow_plot = gp.line(growth.update("Root = Math.sqrt(Year)"), x="Year", y="Root", y_scale=gp.pow_scale(2))
```

Values with no place on a scale, such as zero or below on a log axis, are left out. Calendars and breaks only fit the x axis. `gp.mercator_scale()` places latitude as a web map does, which [choropleths](#choropleth-maps) use by default, so points layered over a map, such as `gp.scatter(cities, x="Lon", y="Lat", y_scale=gp.mercator_scale())`, land on it.

### Large tables

Tables are downsampled on the server, so the client only receives what the plot can show at its current size, zoom, and pan.
These examples plot tens of millions of rows; give the server enough heap, such as `-Xmx8g`.

```python
from deephaven import empty_table
from deephaven.updateby import cum_sum
import deephaven_plugin_gigaplot as gp

# 50 million rows, two series
waves = empty_table(50_000_000).update(
    [
        "X = ii",
        "Signal = Math.sin(ii / 1.0e6) + Math.sin(ii / 997.0) * 0.1 + randomGaussian(0.0, 0.02)",
        "Envelope = Math.cos(ii / 3.0e6)",
    ]
)
waves_plot = gp.line(waves, x="X", y=["Signal", "Envelope"], title="50 million rows")

# A random walk with one row per second for 20 million seconds
prices = (
    empty_table(20_000_000)
    .update(["Timestamp = '2024-01-01T00:00:00Z' + ii * SECOND", "Change = randomGaussian(0.0, 0.05)"])
    .update_by(cum_sum("Price = Change"))
)
prices_plot = gp.line(prices, x="Timestamp", y="Price", title="20 million seconds")

# 10 million scatter points in three clusters
clusters = empty_table(10_000_000).update(
    [
        "Cluster = (int) (ii % 3)",
        "X = randomGaussian(Cluster * 4.0, 1.0)",
        "Y = randomGaussian(Cluster * 2.0, 0.5 + Cluster * 0.5)",
    ]
)
clusters_plot = gp.scatter(clusters, x="X", y="Y", title="10 million points")
```

Zoom in on `prices_plot` and the detail fills in down to individual seconds. While the next table loads, the plot scales up the one it has instead of going blank, then fades the detailed one in:

![Zooming into a 20 million row table. Each zoom first scales up the coarse data, shows a Downsampling status, then fades in the detailed data from the server](../packages/gigaplot/docs/images/downsampling-zoom.gif)

### How downsampling works

Each plot keeps its viewport in `deephaven.ui` state. The client reports the viewport and size it needs drawn, and the component re-renders with a downsampled table for it, which is all the client subscribes to:

1. A one row table of the full extent, from `bounds`, sets the initial viewport. For areas, `area_bounds` also includes zero, and for gantt plots `gantt_bounds` spans the earliest start to the latest end, and every row. A gantt plot's rows and series are numbered on the server, with `update_by` so a ticking table numbers new categories after the rest, and their tables are sent alongside to label the rows and name the series.
2. The client sends the x range and bin width, rounded to powers of two. Small pans and zooms reuse the current table, and the range has a margin so panning stays covered while the next table loads.
3. `downsample` filters the table to the range and aggregates it per bin:
   - Lines keep the first, minimum, maximum, and last value in each bin, with bins at most a pixel wide. This draws the same line as every point would.
   - Areas are downsampled like lines. Stacked areas are summed first, so each column holds the running total, and every total keeps the same rows, so each area meets the one below it exactly.
   - Scatter keeps one point per grid cell of up to 3 pixels, so dense regions send far fewer rows than points. The points kept are in the table's row order, so each keeps its place as the table ticks.
   - OHLC and candlestick bars are resampled into one bar per bin of 4 to 8 pixels, with the first open, highest high, lowest low, and last close.
   - Gantt bars are binned by pixel row and the pixel column they start in, keeping the earliest start and latest end of each bin, then bins in a row that overlap or come within half a pixel are merged into one bar, so a busy row is a handful of bars however many it holds.
4. The client keeps drawing the old table until the new one has data, then swaps it in. A small "Downsampling…" status with a spinner shows in the bottom right of the plot while it waits.

Downsampled tables are aggregations, so a ticking source keeps them ticking. The zoomed out view of a live table follows new rows without new queries until the range has grown enough to need a coarser table.

The downsampling functions can be used on their own to get a reduced table:

```python
from deephaven_plugin_gigaplot import downsample_gantt, downsample_line, downsample_ohlc, downsample_scatter

# At most 4 rows per 10,000 rows of x, from x = 1,000,000 to 2,000,000
reduced = downsample_line(waves, "X", ["Signal", "Envelope"], x_bin=10_000, x_range=(1_000_000, 2_000_000))
```

Pass your own algorithm as `downsample`. It receives the table, the x column, the value columns, and a `Viewport` dict with `x_min`, `x_max`, and `x_bin`, plus `y_min`, `y_max`, and `y_bin` for scatter and gantt plots. The value columns are the y columns, holding running totals for stacked areas, or for OHLC and candlestick plots, the open, high, low, and close columns of each series in turn. For gantt plots, `x` is the start column, and the value columns are the end column, the row column, and the series column when split with `by`, which the result must keep. A column used for more than one of those is passed as an alias of its own, so each can be aggregated differently. It should return a table with the same x and value columns. Define it outside the component so it is not recreated on each render.

On an axis with a scale, `x_bin` and `y_bin` are in positions on the scale, while the ranges stay in column units. The viewport passed to your downsampler holds the scales as `x_scale` and `y_scale`; pass them on to `downsample_line`, `downsample_ohlc`, `downsample_scatter`, or `downsample_gantt`, which bin by position, or use `Scale.position` for the formula of a column's position.

For an `Instant` column, the viewport values are nanoseconds since an origin, which is given in epoch nanoseconds as an integer `x_origin` or `y_origin`. Subtract it from `epochNanos(column)` as a `long` before converting to `double`, so values keep nanosecond precision. `downsample_line`, `downsample_ohlc`, and `downsample_scatter` take the same origins as `x_origin` and `y_origin` arguments.

```python
from deephaven import agg


def bin_averages(table, x, ys, viewport):
    """Plots the average of each bin instead of its extremes."""
    return (
        table.where(f"{x} >= {viewport['x_min']} && {x} <= {viewport['x_max']}")
        .update_view(f"Bin = (long) Math.floor({x} / {viewport['x_bin']})")
        .agg_by([agg.avg([x] + ys)], by="Bin")
        .sort("Bin")
    )


averaged_plot = gp.line(waves, x="X", y="Signal", downsample=bin_averages)
```

Pass `downsample=False` to subscribe to the whole table instead. This is fine for small tables, but is not suited to large ones.

## Debugging the Plugin

It's recommended to run through all the steps in [Using plugin_builder.py](#Using-plugin_builder.py) and [Using the Plugin](#Using-the-plugin) to ensure the plugin is working correctly.  
Then, make changes to the plugin and rebuild it to see the changes in action.
Checkout the [Deephaven plugins repo](https://github.com/deephaven/deephaven-plugins), which is where this template was generated from, for more examples and information.  
The `plugins` folder contains current plugins that are developed and maintained by Deephaven.  
Below are some common issues and how to resolve them as you develop your plugin.  
If there is an issue with the process while following the Installation and Usage steps on the originally generated plugin, please open an issue.

### The Panel is Not Appearing

#### Checking if the Plugin is Registered

If the panel is not appearing or an error is thrown that the import is not found, the plugin may not be registered correctly.
To verify the plugin is registered, check either the console logs or the versions in the settings panel.

- In the console logs, there should be a messaging saying `Plugins loaded:` with a map that includes this plugin.  
  ![plugin map](./_assets/plugin_map.png "Plugin Map")

- To get to the settings panel, click on the gear icon in the top right corner of the Deephaven window. Towards the bottom this plugin should be listed.  
  ![plugin settings](./_assets/plugin_settings.png "Plugin Settings")
- If the plugin is not listed, attempt to rebuild and reinstall the plugin and check for errors during that process.

#### Checking if the Python Package is Installed

- Running `pip list` in the `.venv` environment should show the Python package installed, but this is not a guarantee that the plugin is registered properly.
- The version can also be checked directly from the Python console with:

```{python}
from importlib.metadata import version
print(version("deephaven_plugin_gigaplot"))
```

### The Panel is Appearing but with Errors or Not Functioning Correctly

Check both the Python and JavaScript logs for errors as either side could be causing the issue.

## Distributing the Plugin

To distribute the plugin, you can upload the wheel file to a package repository, such as [PyPI](https://pypi.org/).
The version of the plugin can be updated in the `setup.cfg` file.

There is a separate instance of PyPI for testing purposes.
Start by creating an account at [TestPyPI](https://test.pypi.org/account/register/).
Then, get an API token from [account management](https://test.pypi.org/manage/account/#api-tokens), setting the “Scope” to “Entire account”.

To upload to the test instance, use the following commands:

```sh
python -m pip install --upgrade twine
python -m twine upload --repository testpypi dist/*
```

Now, you can install the plugin from the test instance. The extra index is needed to find dependencies:

```sh
pip install --index-url https://test.pypi.org/simple/ --extra-index-url https://pypi.org/simple/ deephaven_plugin_gigaplot
```

For a production release, create an account at [PyPI](https://pypi.org/account/register/).
Then, get an API token from [account management](https://pypi.org/manage/account/#api-tokens), setting the “Scope” to “Entire account”.

To upload to the production instance, use the following commands.
Note that `--repository` is the production instance by default, so it can be omitted:

```sh
python -m pip install --upgrade twine
python -m twine upload dist/*
```

Now, you can install the plugin from the production instance:

```sh
pip install deephaven_plugin_gigaplot
```

See the [Python packaging documentation](https://packaging.python.org/en/latest/tutorials/packaging-projects/#uploading-the-distribution-archives) for more information.
