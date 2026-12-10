# Data sources

A `PlotDataSource` is the only thing a plot needs. It has no Deephaven specific
concepts, so anything that can describe series and produce points can back a
plot.

## The contract

```ts
interface PlotDataSource {
  getShape: () => Promise<PlotShape>;
  requestSeriesData: (request: SeriesDataRequest) => Promise<SeriesDataResult>;
  addEventListener: ...;
  removeEventListener: ...;
  close?: () => void;
}
```

### Shape first

`getShape` is the only thing required up front. It returns the series list and,
if cheaply available, the overall bounds:

```ts
{
  series: [{ id: 'a', name: 'Ask', type: 'line' }],
  bounds: { xMin: 0, xMax: 1000, yMin: -5, yMax: 5 },
}
```

No point data is needed here. The bounds are used to pick the initial viewport;
omit them and the plot starts on a unit viewport until data arrives. To start
somewhere other than all of the data, such as the first rows of a long
schedule, add an `initialViewport` in data units, at any time; the plot moves
there the first time a shape has one, unless the user has already moved it.

The shape can also label the axes in the source's own units with
`xAxisTicks` and `yAxisTicks`. Each is an `AxisTickGenerator` that takes the
visible range and a target count and returns `{ value, label }` ticks. Without
one, an axis shows evenly spaced numbers from `linearTicks`. The plot asks for
fewer x ticks when their labels would overlap. A y axis also passes the most
ticks whose labels fit, `maxCount`, for generators that label densely, such as
`createCategoryTicks`.

The shape can also give each axis a [scale](scales.md), `xScale` and
`yScale`, such as a business calendar that removes nights and weekends, or a
log scale. Its ticks take precedence over `xAxisTicks` and `yAxisTicks`. Data
stays in data units; the plot maps it to positions.

Hovered values in tooltips are formatted by `xAxisFormatter` and
`yAxisFormatter`. Each is an `AxisValueFormatter` that takes a value and the
data units one screen pixel spans, so it can show as much precision as the plot
resolves. Without one, values are numbers from `formatValue`. A source with
custom ticks usually wants a matching formatter, such as dates for timestamps.

A shape can add axes besides the primary x and y, in `axes`, each with an id,
a dimension, an edge to be drawn along, and its own label, ticks, formatter,
scale, and range. A series names the axes it is drawn against in `xAxis` and
`yAxis`. `bounds` then covers only the series on the primary axes. Each series
is requested in the units of its own axes: its `viewport`, `xScale`, and
`yScale` are those of the axes it is drawn on.

This split matters for large or remote data. A source can describe a billion row
table instantly, then serve only what the current viewport can actually resolve.

### Serving data

`requestSeriesData` receives the viewport, the plot area size in pixels, and the
series style, and returns the points to draw. See
[downsampling.md](downsampling.md) for how to use those parameters.

`complete` tells the plot whether the result contains every point the source
holds for that series:

| `complete` | Meaning                | Effect                                 |
| ---------- | ---------------------- | -------------------------------------- |
| `true`     | Nothing was dropped    | Deltas are applied incrementally       |
| `false`    | The result was reduced | Deltas trigger a fresh request instead |

Getting this wrong is the one way to corrupt a plot: reporting `complete: true`
for reduced data makes append offsets point at the wrong place. When in doubt,
report `false`.

For `line` series the result must be sorted ascending by `x`.

`scatter3d` and `line3d` series also carry a `z` column, and their bounds
`zMin` and `zMax`. A 3D plot has no pixel columns to reduce points into, so it
asks once with the shape's bounds as the viewport and expects every point, with
`complete: true`, then relies on deltas. `line3d` points are joined in the
order given. Give the shape bounds with a z range to fix the box; without one,
the box fits the data.

`pie` series carry `labels`, a string per row naming its slice, with `y` its
value and `x` its row. Build them with `pieSeriesData(labels, values)`. Rows
sharing a label are one slice, and only positive values are drawn. A pie plot
asks once for every row, with `complete: true`, as a 3D plot does, then
relies on deltas, so a live pie usually sends a `replace` of every slice when
anything changes, which is cheap for the few hundred rows a pie can show.
Every helper keeps `labels` in step through appends, updates, and trims.

`sankey` series have a row per link: `labels` names the node it flows from,
`targets` the node it flows to, and `y` its value, with `x` its row. Build
them with `sankeySeriesData(sources, targets, values)`. Rows sharing both ends
are one link, and only positive values are drawn. A Sankey plot asks once
for every row, as a pie does, then relies on deltas, and lays the whole
diagram out again on every change. Every helper keeps `targets` in step with
`labels`.

Requests carry an `AbortSignal` that fires when a newer viewport supersedes
them. Honour it for anything expensive.

### Notifying of changes

Extend `AbstractPlotDataSource` to get the event plumbing:

```ts
class MyDataSource extends AbstractPlotDataSource {
  onServerUpdate(points: SeriesData) {
    this.fireDataChanged([{ type: 'append', seriesId: 'a', data: points }]);
  }

  onSeriesAdded() {
    this.fireShapeChanged(this.buildShape());
  }
}
```

Deltas are expressed against the source's own data, and describe a change the
source has **already applied**:

| Delta       | Meaning                             |
| ----------- | ----------------------------------- |
| `append`    | Points added to the end             |
| `update`    | Points changed starting at `offset` |
| `trimStart` | The first `count` points removed    |
| `replace`   | All data replaced                   |
| `clear`     | All data dropped                    |

Prefer `append`, `update`, and `trimStart` over `replace`. They are what lets
the WebGPU renderer write just the changed bytes into an existing GPU buffer
instead of re-uploading a series.

A rolling window, such as the last N points of a ticking table, is `trimStart`
for the points that left plus `append` for the ones that arrived. Do not
`replace` the whole window on every tick: that uploads every point again.
`trimSeriesData` drops the front of a `SeriesData` without copying, for a
source that keeps its own window.

Do not mutate a `SeriesData` after handing it to a delta; renderers copy what
they need, but the plot may still be reading it.

A source that reduces its data, such as one downsampled on a server, may
replace it with the same data reduced for another viewport. Pass `true` as
`fireDataChanged`'s second argument, which sets `resampled` on the event, to
say nothing in it moved. The plot draws it as usual, but a plot with
`animation` on does not move points to it, since points of two reductions do
not pair up.

`ohlc` and `candlestick` series carry `open`, `high`, and `low` arrays parallel
to `x` and `y`, with `y` holding the close. Build them with
`createOhlcSeriesData` or `ohlcSeriesDataFromArrays`, and send the same columns
in every delta for the series.

`gantt` series carry an `xEnd` array parallel to `x` and `y`: each bar runs
from `x` to `xEnd` in the row at `y`, and a bar with no end is a milestone at
its start. Rows are 1 apart, and need not be in any order. Build them with
`createGanttSeriesData` or `ganttSeriesDataFromArrays`. To label rows with
names, give the shape the ticks and formatter of `createCategoryTicks` and
`createCategoryFormatter`; with `reversed`, category `i` is at row `-i`, so
the first is at the top and new ones are added below. Category ticks label
every row whose label fits, from the `maxCount` the y axis passes its tick
generator. A series' style can set `barHeight`, as a fraction of a row, such
as thin bars for the summaries of a schedule, and `barLabels`, which labels
each bar with its row's name beside its end, for one bar per row.

`choropleth` series carry a `geometry`, the outlines of their regions, packed
into flat arrays by `RegionGeometryBuilder`, `createRegionGeometry`, or
`regionGeometryFromGeoJSON`, and a `value` array with a row per region, which
picks its color. `x` and `y` are a point inside each region, which hover
reports. Build them with `choroplethSeriesData(geometry, values)`. Geometry is
immutable and shared by reference: a renderer keeps its triangles, and a
downsampler its levels of detail, by its identity, so a choropleth whose values
tick sends `update` deltas of `value`, and only `replace` when its regions
change, with a new geometry. A plot asks again for a replaced choropleth, so
its new regions are downsampled. A descriptor's `valueRange`, the range of all
of its values, keeps colors from shifting as downsampling averages extremes
away; `StaticDataSource` and `ChoroplethDataSource` fill it in.

`regionGeometryFromGeoJSON` reads polygons and multipolygons, a region per
feature, by `idKey`, as plotly's `featureidkey`, and names them by `nameKey`.
With `unwrapLongitude`, rings crossing the antimeridian are joined across it
rather than drawn the long way round, and rings around a pole are closed
through it, as Natural Earth's Russia, Fiji, and Antarctica need.

`area` series are filled from `y` down to an optional `base` array, or to zero
without one. To stack areas, a source sends each one's running total as `y` and
the total below it as `base`, and sets `stacked` on its descriptor, so hover
reports the series' own value. `stackSeriesData` does this for series that
share x values point for point, optionally normalized to a fraction or percent.
Stack before downsampling, or with every series kept to the same points, so
each area's base is exactly the top of the one below.

## Bundled sources

- **`StaticDataSource`** — arrays already in memory, downsampled per request.
- **`LayeredDataSource`** — several sources drawn together as layers, each
  against the axes it names. Series ids are prefixed with their layer's index.
  See [architecture](architecture.md#axes).
- **`ChoroplethDataSource`** — `choropleth` series whose values change, such as
  a map of live readings: `setValues` updates values in place with an `update`
  delta and follows the value range, and `setGeometry` replaces the regions.
  Its shape has an `aspectRatio` of 1, as a map is drawn.
- **`SankeyDataSource`** — `sankey` series whose links change, such as the
  totals of a live table: `setLinks` replaces a diagram's links with a
  `replace` delta.
- **`PieDataSource`** — `pie` series whose slices change, such as the totals
  of a live table: `setSlices` replaces a pie's labels and values with a
  `replace` delta.
- **`StreamingDataSource`** — a seeded random walk that appends over time and
  emits `append` deltas. With `maxPoints`, it keeps a rolling window and also
  emits `trimStart` deltas. `tick()` drives it manually so tests do not need
  timers.

The generated ones are seeded, which is what keeps the demo app and its e2e
tests deterministic.

## Adapting Deephaven

The [plugin](../../../deephaven-plugin-gigaplot) adapts Deephaven tables in
`TableDataSource`. With server side downsampling, which is the default:

- `getShape` takes its bounds from a one row table of the full extent,
- `requestSeriesData` turns the viewport and pixel size into downsample
  params, asks the server for a table reduced to them, and returns whatever is
  loaded with `complete: false`,
- when the new table's first update arrives it replaces the old one with
  `replace` deltas, which makes the plot ask again and draw the new data.

Params are snapped to powers of two, so small pans and zooms reuse the table
already loaded instead of querying again.

`Instant` columns are epoch nanoseconds, which a float64 can only hold to the
nearest 256 ns. `TableDataSource` plots them as nanoseconds since an origin, a
whole second near the first value it sees, so every nanosecond is kept. The
origin is sent with the downsample params as `x_origin` or `y_origin`, and the
server subtracts it as a `long` before binning. The axis is labelled with
`createTimeTicks`, which places ticks on round times in the user's time zone and
formats them with their workspace date format.
