# Architecture

## Layers

```mermaid
flowchart TD
  Plot["Plot (React)"] --> PlotView
  PlotView --> PlotDataSource
  PlotView --> AxisPainter
  PlotView --> Registry[RendererRegistry]
  Registry --> WebGpu[WebGpuRenderer]
  Registry --> Canvas[CanvasRenderer]
  PlotView --> WebGpu
  PlotView --> Canvas
```

- **`PlotDataSource`** supplies the shape and the data. It knows nothing about
  rendering.
- **`PlotView`** owns the DOM, the viewport, and the data request lifecycle. It
  is framework free.
- **`PlotRenderer`** draws series into a canvas. It knows nothing about where
  data came from.
- **`Plot`** is a thin React wrapper around `PlotView`.

The only thing that talks to both a source and a renderer is `PlotView`, which
keeps the two independently replaceable.

## DOM layout

`PlotView` builds five stacked canvases inside the container:

| Layer                               | Size           | Drawn by          |
| ----------------------------------- | -------------- | ----------------- |
| `canvas[data-dh-plot-layer=axes]`   | Full container | `AxisPainter`     |
| `canvas[data-dh-plot-layer=data]`   | Plot area only | The renderer      |
| `canvas[data-dh-plot-layer=labels]` | Full container | `BarLabelPainter` |
| `canvas[data-dh-plot-layer=legend]` | Full container | `LegendPainter`   |
| `canvas[data-dh-plot-layer=hover]`  | Full container | `HoverPainter`    |

The data canvas is positioned inside the theme margins and sized to exactly the
plot area. A renderer therefore maps the viewport onto its whole canvas and
never has to know about margins, clipping, or axis chrome. Because
`AxisPainter` and `LegendPainter` are shared, every renderer produces identical
axes, gridlines, and legend. The legend sits above the data so series never
cover it. With `legendPosition: 'right'` it is drawn beside the plot area
instead, and the plot area narrows to fit the widest series name, up to 40% of
the plot's width.

The legend is interactive, as plotly's is. `LegendPainter` records where it
drew each entry, and `PlotView` hit tests clicks against them, so a press on an
entry never pans. A click hides or shows the entry's series, and a double
click, as the browser counts one, shows it alone, or every series again if the
rest were all hidden. Each fires a `legendclick` or `legenddoubleclick` event
first, which can `preventDefault`. Hidden series are marked `hidden` on the
descriptors of the plot space shape: renderers skip them without dropping their
data or changing anyone's colorway color, hover and clicks pass over them, and
the legend dims them by the theme's `legendHiddenOpacity`. A source can start a
series hidden the same way. `setHiddenSeries`, `toggleSeries`, and
`isolateSeries` change them from code, and `visibilitychanged` reports them.

A `choropleth` series is not listed in the legend. Its color scale is shown in a
color bar at the right of the plot instead, drawn by `LegendPainter` on the
legend layer, with ticks over its value range and its name above it, unless its
style turns `colorBar` off. The plot area narrows to fit the bars, in steps of
8 pixels, so labels changing width as values tick rarely move it.

Text on the data, such as the labels beside `gantt` bars with `barLabels`, is
drawn by `BarLabelPainter` on a layer of its own between the data and the
legend, since renderers draw data only. It reads the data the renderer holds,
as hover does, labels a bar with its row's name from the y axis formatter, and
only draws while rows are tall enough for text, up to `MAX_BAR_LABELS` a
frame.

The container carries two attributes that are useful for tests and debugging:

- `data-dh-plot-renderer` — the name of the resolved renderer
- `data-dh-plot-status` — `loading` while data requests are outstanding,
  `ready` otherwise

## Renderer selection

`RendererRegistry.resolve` walks the preference list in order and returns the
first factory that:

1. is registered,
2. declares support for every series type in the plot, and
3. reports `isSupported()` as true.

Support probes are asynchronous, because requesting a WebGPU adapter is, and
results are cached per renderer name. A renderer that throws during its probe is
treated as unsupported rather than failing the plot.

Registering a new renderer is the only thing needed to make it selectable:

```ts
import { defaultRendererRegistry } from "gigaplot";

defaultRendererRegistry.register(mySvgRendererFactory);
```

## Data flow

There are two paths for getting data into a renderer.

**Pull**, on viewport or size change:

1. `PlotView.requestData` builds a `SeriesDataRequest` per series carrying the
   viewport, the plot area size in pixels, and the series style.
2. The source resolves `{ data, complete }`.
3. `PlotView` calls `renderer.setSeriesData` and marks the frame dirty.

Any request still in flight is aborted through an `AbortSignal`, and responses
from a superseded revision are discarded, so only the latest viewport wins.

**Push**, when the source signals a change:

1. The source emits `datachanged` with `SeriesDelta`s.
2. `PlotView` forwards a delta to the renderer only if the last result for that
   series was `complete`. Otherwise the renderer holds downsampled data whose
   indexes no longer line up with the source, so a fresh request is made
   instead.

Requests are coalesced onto an animation frame. A source that ticks faster than
the display would otherwise queue work that is immediately superseded, so at
most one request goes out per frame no matter how many things asked for one.

A viewport change on a series the renderer already holds in full skips the
request entirely: the source has nothing more to give, so panning and zooming
cost only a redraw. This is what keeps the delta path cheap for a live plot
whose viewport is following its data.

### Animated updates

With the `animation` option, series move to new data rather than jump.
`PlotView` and `Plot3DView` do this alone, so it works with every renderer: a
`SeriesAnimator` (`view/seriesAnimation.ts`) keeps a `from` and `to` copy of
each moving series, and on every frame hands the renderer positions eased
between them with `setSeriesData`, until the last frame hands it `to` itself.
Hover and the bar labels see the positions drawn, while home, the legend, and
a 3D plot's box follow `to`.

Points are paired by index, the same way deltas address them, and every
column a point is drawn from moves: `x`, `y`, `z`, `xEnd`, `open`, `high`,
`low`, `base`, and `value`. A choropleth's regions only change color, so its
data moves only between values on the same `geometry`, by identity; new
regions jump. An `update` or `replace` moves points from where they are drawn
now, even mid flight. An animation that interrupts another eases out rather
than in and out, so what is moving carries on at speed instead of stopping to
start again, which under data that ticks faster than it moves would leave it
ever further behind. `append` and `trimStart` alone move
nothing, so they still go to the renderer as deltas, which keeps a rolling
window as cheap as without animation. Points added appear where they end, and
points removed go at once.

A series whose data was downsampled, such as one from the Deephaven plugin,
gets a fresh request on every change instead of deltas. Only requests made
because the data changed start an animation, and only while the user has not
zoomed or panned since the data drawn was asked for, since points of data for
another view pair with nothing on screen. Nor does a `datachanged` a source
marks `resampled`, such as the plugin's table downsampled again for a new
viewport. Data that arrives for a series already moving, in the same view,
retargets it instead (`retargetTransition`): each point's start is moved so it
stays where it is drawn, and it curves to its new end by the time it was to
arrive, so data reduced again for the same positions changes nothing. Finer
data the plot asked for while following its own data does not fade in over
stale data as it does while zooming, which would draw new points where they
land. Data for a viewport the user moved to is drawn at once. Series longer
than `maxPoints` always jump, since every frame uploads the whole series.

While a plot follows its data, its axes ease to each new home over the same
duration rather than jumping, as do the ranges of linked axes, once data is
shown. Requests are made for the new home at once; only drawing and hover use
the view in between, which `withDrawnView` swaps in around each frame. Any
zoom, pan, or reset by the user ends the easing. A plot reports ready once its
animations and easing end, as it does for fades.

Pies and Sankey diagrams animate their layouts instead, in `PieView` and
`SankeyView`, from the layout last drawn, which `CanvasChartView` asks them
to keep with `beforeSeriesDataChange` just before a series' data changes.
`tweenPieLayout` pairs slices by label and moves each one's share and place,
then lays slices end to end in the order of their places, so the pie stays
whole as slices change order. `tweenSankeyLayout` pairs nodes by label and
links by the labels of their ends, and moves their positions and sizes. In
both, what is new grows from nothing and what is gone shrinks away.

## Viewport following

A plot starts unpinned and keeps its viewport on the full extent of the data, so
a streaming source stays in frame as it grows. The first zoom or pan pins the
viewport and stops the following; double clicking resets and unpins it again.

A plot given an `initialViewport` starts pinned there instead, such as on the
first rows of a long schedule, and double clicking still shows all of it. A
source can send one in its shape too, once it knows its bounds; the plot moves
there the first time a shape has one, unless the user has already moved it.

A shape with an `aspectRatio`, as a `ChoroplethDataSource`'s has, or the
option of the same name, keeps a unit along y that many times the screen size
of a unit along x, such as 1 for a map, so it is never stretched. Every
viewport the plot moves to is widened along one axis about its middle to keep
it, home included. Resizing fits home again, or, once the user has moved the
plot, keeps its middle and zoom and shows more or less around it, as a web map
does. The wheel over an axis zooms both axes, and a box zooms to fit it.

The wheel zooms about the cursor by default. With `wheel: 'pan'` it scrolls the
plot instead, down and across as a wheel or trackpad moves, and across with
shift held, as a long document scrolls, and zooms with ctrl or cmd held, which
is also how browsers report a trackpad pinch.

Either way, the wheel over an axis' tick labels zooms that axis alone, such as
time on a schedule while its rows stay readable. Dragging with shift held
draws a box and zooms to it on release; a box no more than a few pixels tall
zooms x alone, and one as narrow zooms y alone. Axes besides the primary ones
follow through their links, as for any zoom.

## Rendering

`PlotView` never draws synchronously. Changes call `invalidate()`, which
schedules one `requestAnimationFrame`, so a burst of deltas or resize events
coalesces into a single frame. A `frame` event is emitted after each draw.

Note that a WebGPU frame is submitted, not completed, by the time `frame` fires.
Measuring it tells you the CPU cost of a draw, not the GPU cost.

## Hover

Moving the cursor over a plot hit tests the data the renderer is drawing,
through the renderer's read only `getSeriesData`. Renderers already keep a CPU
copy of each series with deltas applied, so hover needs no extra copy and no
round trip to the source. What it reports is exactly what is on screen,
downsampled or not.

- **Line** series snap to the cursor's x: each reports its point nearest the
  cursor along x, anywhere from one end of the line to the other. Points
  sharing that x, like the min and max a downsampler keeps per pixel column,
  are told apart by the one nearest the cursor along y.
- **Area** series snap along x like lines. A `stacked` area is drawn at its
  running total, `y`, but reports its own value, `y - base`, which the tooltip
  box lists.
- **OHLC** and **candlestick** series snap along x like lines, and report the
  bar's open, high, and low as well as its close. The tooltip box lists each
  on a row of its own.
- **Scatter** series report their point nearest the cursor only when it is
  within half the point size plus `hoverDistance` pixels.
- **Gantt** series report the bar under the cursor, as drawn at its least
  size, or else the nearest within `hoverDistance` pixels. Bars of every gantt
  series compete, so only the nearest are reported, and a bar in the next row
  is not listed with the one under the cursor. The tooltip box is headed by the
  bar's row, formatted by the y axis, and lists its start and end, and the
  marker outlines the bar.
- **Choropleth** series report the region under the cursor, by a grid index
  of the regions' bounds built once per geometry and a test of the point in
  their rings. The tooltip box is headed by the region's name, or the number
  of regions a merged cell stands for, and lists its value, formatted by the
  series' `valueFormatter`; the marker outlines the region.

`HoverPainter` draws the result on its own layer above the data. Moving the
cursor marks only that layer dirty, so the renderer and `AxisPainter` do not
redraw. Any frame that does redraw the data also hit tests again, so a tooltip
follows data streaming in under a cursor that is not moving.

Downsampled lines keep their own points in each pixel column, so lines snapped
to the cursor rarely share an exact x. The painter treats points within a pixel
of each other as sharing one, which is all the plot can tell apart anyway.

Which parts are drawn is set by the `tooltip` option: a box listing each value
beside the cursor, markers on the points, dashed guides to the axes, and labels
on the x and y axes. The y labels sit level with their values, in their series'
colors, and move apart only where they would overlap. The `hover` event reports
the hovered points whether or not anything is drawn, for apps that render their
own tooltip. Hit testing is a linear scan, so it is skipped entirely when
nothing is drawn and nobody listens.

A click on the plot area, as opposed to a drag, hit tests the same way and
fires a `click` event of where it was, in data units, and the points a tooltip
would show there, which may be none. Zooming and panning fire
`viewportchanged` on every step, including as the plot follows its data, so
`relayout` reports only where the user or a call left the viewport: when a
drag ends, or 200 ms after the last wheel step, reset, or `setViewport`, with
the range of every axis by id. The React `Plot` takes `onLegendClick`
handlers that return `false`, or a promise of it, to keep the series as they
are, which lets a handler on a server decide.

Values are formatted by the shape's `xAxisFormatter` and `yAxisFormatter`, or
by `formatValue`, which shows as many decimals as one screen pixel resolves.

## WebGPU renderer

Every WebGPU plot on the page shares one `GPUDevice`, its shader modules, and
its pipelines, resolved once through `getSharedWebGpu()`. Only the canvas
context is per plot.

This is a large part of why WebGPU is the primary renderer rather than WebGL. A
document can hold roughly 8-16 live WebGL contexts before the browser starts
dropping the oldest, which makes a dashboard of many charts unworkable. WebGPU
canvas contexts are cheap views onto a shared device, so the count is bounded by
memory rather than by a hard context limit. Sharing also means shaders compile
once instead of once per plot. The `Many plots` example in `gigaplot-demo` puts 64
plots on screen at once, all ticking, to exercise this.

Destroying a plot unconfigures its own canvas and frees its buffers; the shared
device stays alive for the others and is only rebuilt if it is lost.

Each series owns:

- a storage buffer of `vec2<f32>` positions, or for `ohlc` and `candlestick`
  series five `f32` per bar: x, open, high, low, and close, or for `area`
  series three `f32` per point: x, y, and the base of the fill, or for `gantt`
  series a `vec4<f32>` per bar: start, end, row, and 1 if the bar has a start
  and row to draw at,
- a uniform buffer holding the viewport, colors, resolution, and size,
- for an `area`, a second uniform buffer with the stops of its fill, up to 16.

Bars are drawn as instanced, axis aligned strokes: three per `ohlc` bar (the
low to high line and the open and close ticks) and two per `candlestick` (the
line and the body). Bar width comes from the smallest x gap between bars,
recomputed when the data changes, times the theme's `ohlcBarWidth`.

Gantt bars are one instanced quad each, from start to end, and the theme's
`ganttBarHeight` of a row tall, rows being 1 apart along y. A bar narrower than
`ganttMinBarWidth` pixels, or shorter than a pixel, grows about its center, so
milestones and dense rows still show. Bars are axis aligned, so a pixel's
coverage is the exact overlap of its square with the bar, which keeps edges on
pixel boundaries crisp.

A `choropleth` series' regions are triangulated once per geometry, by a fan
for a convex outline without holes, such as a grid cell, and by earcut
otherwise, cached by the geometry's identity. Its buffers are a vertex buffer
of positions, relative to the geometry's center, and each vertex's region, an
index buffer of triangles, a storage buffer of the outlines' edges, and a
storage buffer of a value per region. The edges are made the first time they
are drawn: each border once for a translucent outline, which would otherwise
be darker where regions meet, and every ring's edges for an opaque one, which
looks the same and skips finding them. Outlines are not drawn at all while
regions average less than the theme's `regionBorderMinSize` pixels across,
where they would cover more than the fills and could number millions. A
fill pipeline colors each triangle in its vertex shader from its region's
value and a color scale of up to 16 stops in a uniform, and an edge pipeline
draws the outlines as instanced segments covering exactly as much of each pixel
as a canvas would, since outlines are often thinner than a pixel. WGSL does not
reliably keep NaN checks, so a missing value is uploaded as a sentinel. New
values of the same regions are one `writeBuffer` of the range that changed,
which is all a ticking map uploads, and the same geometry arriving again from
a downsampler is kept. Choropleths skip the stale data fade of zooming, which
would retain, and upload again, a copy of the outlines. Choropleths are drawn with area fills, under everything else, so
points and lines layered over a map are never hidden by it, and always sharp:
they skip the stale pixel grid.

Areas are drawn in two passes, in both renderers: every area's fill first,
then every series as usual, which draws an area's line along its top. So a
stacked area never covers the line of the one below, as in plotly. The fill
pipeline draws one instanced quad per segment, covering its bounding box, and
fills each pixel whose sample lies between the segment's top and base. A pixel
belongs to one segment, half open in x and y, and its sample is computed from
the framebuffer position rather than interpolated per quad, so neighbouring
segments and stacked areas meet without gaps or double blending. Fill edges are
not antialiased; the line over the top hides the steps. Gradient colors are
blended unpremultiplied, like a canvas gradient.

This layout is what makes incremental updates cheap:

- **Appending** writes only the new points at an offset with `writeBuffer`. No
  existing data is touched.
- **Trimming** the front, with `trimStart`, moves where drawing starts in the
  buffer: draws pass the first point kept as `firstInstance`. No data moves.
  When a rolling window reaches the end of its buffer, it is uploaded again from
  the front with room for as many points again. That keeps the cost per
  appended point constant.
- **Panning and zooming** rewrite a 96 byte uniform. No point data moves at all.
- **Growth** doubles the buffer and re-uploads once, amortized across appends.

Positions are stored relative to a per series origin. An absolute `f32` loses
roughly two minutes of resolution on an epoch millisecond timestamp, which is
visible as jitter; storing offsets from an origin and shifting the viewport by
the same origin keeps values small. The origin is re-baselined whenever a series
is fully replaced or uploaded again, so a window that rolls far keeps its
precision.

Antialiasing is done in the fragment shader rather than with MSAA: points fade
out by distance from their center, and line segments by distance from their
centerline. That avoids a multisampled render target and gives smoother edges.
Segments are drawn as instanced quads extended by half the line width along
their direction, which closes the gap at joins without a separate join pass.

Renderers own their copy of series data. Sources are allowed to return their
internal arrays, so a renderer that applied a delta in place would corrupt the
source.

## Canvas renderer

Deliberately naive: every `render` redraws everything, and `applyDeltas` just
updates its copy. It exists so the package works everywhere, and as the
reference for what WebGPU output should look like.

## 3D plots

`scatter3d` and `line3d` series are drawn by `Plot3DView`, with `Plot3D` as its
React wrapper, rather than by `PlotView`. A 3D plot has no viewport to pan or
pixel columns to downsample into, so it shares the model and sources but little
of the 2D view.

- **Data.** 3D series carry a `z` column in `SeriesData`, which every helper
  keeps in step like the bar and area columns. Bounds gain optional `zMin` and
  `zMax`. Sources never downsample 3D series, so `Plot3DView` asks for each
  series once and then applies deltas, the way `PlotView` treats a complete
  series.
- **Camera.** The data's box, from the shape's bounds when they have a z range
  or else fitted to the data, is scaled to a cube from -1 to 1 with z up. The
  camera orbits its center by azimuth and elevation, at a distance that fits
  the box in view unless one is given. Dragging rotates, the wheel zooms, and
  double clicking returns to the starting camera. `createProjection3D` builds
  the 64 bit matrix from data to clip space that the renderers, the box, and
  hover all share.
- **Layers.** The same four canvases, with the same attributes. The data layer
  covers the whole plot, less a legend beside it. `Axis3DPainter` draws the
  walls of the box behind the data, with gridlines, and labels each axis along
  an outside edge, on the layer underneath, so the walls never cover data.
- **Renderers.** `WebGpu3DRenderer` and `Canvas3DRenderer` are registered in
  `defaultRenderer3DRegistry` under the same names as the 2D ones, so one
  preference list works for both. The Canvas renderer projects on the CPU and
  paints back to front. The WebGPU renderer shares the device and writes deltas
  into storage buffers of `vec4` points, relative to a per series origin
  folded into the matrix. It draws every series twice: first writing the depth
  of pixels at least half opaque, then color depth tested against it. Opaque
  data hides what is behind it whatever order it is drawn in, while
  antialiased edges still blend instead of leaving a ring that hides what is
  drawn after them.
- **Hover** projects every point the renderer holds and picks the one under
  the cursor, nearest the camera on a tie, and lists its x, y, and z.

`pointScaling: 'perspective'` sizes points by their distance from the camera,
and `depthFade` fades data with distance, which together with `showAxes:
false` and a camera inside the box makes a star field.

## Pie charts

`pie` series are drawn by `PieView`, with `PiePlot` as its React wrapper, a
pie per series side by side, each under its name when there are several. A
pie has no axes or viewport, so it shares the model, sources, theme, and
`LegendPainter`, but nothing else of the 2D view.

- **Data.** A pie's `SeriesData` carries `labels` beside its values in `y`.
  `layoutPie` sums rows sharing a label, drops values that are not positive,
  orders slices largest first unless `sort` is off, and turns each share into
  angles from 12 o'clock, clockwise unless `direction` says otherwise. Pies
  are never downsampled, so `PieView` asks for each series once and then
  applies deltas, keeping its own copy, as `Plot3DView` does.
- **Colors.** Each label takes the next color of the colorway the first time
  any pie draws it, and keeps it, so slices of a live pie keep their colors
  as they change size and place, and pies sharing labels share colors. A
  series' `sliceColors` names colors by label, which use none of the
  colorway.
- **Layers.** Three canvases: the data, the legend, and hover. `PiePainter`
  draws every slice, cut apart by outlines in `pieBorderColor`, and writes
  each slice's `textInfo` on it in a color contrasting with the slice, only
  where it fits. The legend lists each label once, beside the pies by
  default, or in a row of its own across the top. Clicking an entry hides
  its slices, and the rest fill the pie, as in `PlotView`. `PieHoverPainter` outlines
  the slice under the cursor, and lists its value and share in the same
  tooltip box 3D plots use.
- **Rendering.** Pies are drawn with Canvas 2D, and report `canvas` as their
  renderer. A pie is at most a few hundred arcs, which a canvas draws exactly
  antialiased in well under a millisecond, so there is nothing for the GPU to
  speed up. 2D and 3D renderers do not declare `pie`, so a pie series in a
  `Plot` or `Plot3D` fails with a clear "cannot draw" error, and `PieView`
  refuses other series the same way.

`PieView` and `SankeyView` share `CanvasChartView`, which owns the container,
the canvases, the theme, sizing, frames, data requests and deltas, the
cursor, clicks, and legend clicks, so each only lays out, paints, and hit
tests its own data. A click on a slice, node, or link fires `click` with what
the hover would report.

## Sankey diagrams

`sankey` series are drawn by `SankeyView`, with `SankeyPlot` as its React
wrapper, a diagram per series side by side, each under its name when there
are several. Like a pie, a Sankey diagram has no axes or viewport.

- **Data.** A Sankey's `SeriesData` has a row per link: `labels` names the
  node it flows from, `targets` the node it flows to, and `y` its value.
  Every helper keeps both string columns in step.
- **Layout.** `layoutSankey`, in `view/sankeyLayout.ts`, sums rows sharing
  both ends, drops values that are not positive and links from a node to
  itself, and leaves out links that close a loop, found by walking from
  nodes in the order they appear. Nodes go in columns along the longest
  path to them, aligned by `nodeAlign`, each as tall as the larger of its
  flows in and out on one scale fitting the fullest column. Nodes are then
  moved toward the height their links would run level at and pushed apart,
  in a few passes each way, as d3-sankey does, and each node's links are
  stacked in the order of the nodes at their other ends. It is a pure
  function of the data, the area, and the `previous` layout, which
  `SankeyView` passes for each series: while the links are the same ones,
  only their values changing, nodes keep their order in each column rather
  than being sorted again, so a live diagram's nodes do not jump about as it
  ticks; when links come or go, nodes start from their old order and may
  settle on another. Links are cubic curves with both control points
  halfway across, so hit testing solves the curve for the cursor's x.
- **Colors.** Each node takes the next color of the colorway the first time
  it is drawn, and keeps it, as pie slices do. A series' `nodeColors` names
  colors by node. Links take the color of the node they flow from, faded by
  `sankeyLinkOpacity` so links crossing show through.
- **Layers.** Two canvases: the data and hover. `SankeyPainter` draws links,
  then nodes, then each node's name on the side toward the middle of its
  diagram, skipping names that would overlap. `SankeyHoverPainter` brings
  out the hovered link, or every link of the hovered node and outlines it,
  and lists its values in the tooltip box.
- **Rendering.** Canvas 2D, reporting `canvas`, as for pies. No 2D or 3D
  renderer declares `sankey`.

## Scales

Each axis has a [scale](scales.md), linear unless the shape or the plot's
options give it another, such as a log axis or a business calendar without
nights and weekends. `PlotView` works in positions on the scales and converts
only at its edges: data and deltas from the source are mapped before the
renderer gets them, the shape everything draws from has its bounds, ticks, and
formatters wrapped to read data values, and requests, the viewport, and hover
are in data units. Renderers, `AxisPainter`, and hover never see a scale, and
lines join neighbouring points across a break, so a market's close runs into
the next open.

## Axes

A 2D plot has a primary x axis and a primary y axis, along the bottom and
left by default, and any number of others in the shape's `axes`, such as a
second y axis on the right for series in other units. Each series is drawn
against the axes its `xAxis` and `yAxis` name, or the primary ones.

The viewport is the primary axes' range. Every other axis is _linked_ to the
primary axis of its dimension: its range is the primary's scaled and offset.
Going home sets each link, so every axis shows its own data at home, from its
`range`, or else its series' bounds, or else the data loaded. Zooming and
panning only move the viewport, so every axis moves with it, and series keep
their places relative to each other. A plot following its data links its axes
again as the data grows; a pinned plot keeps its links, and links only axes
that are new.

`PlotView` gives each series on another axis a viewport of its own, in the
units of its axes:

- requests ask for each series in its own viewport and scales, so a source
  downsamples each for the axes it is drawn on,
- `setViewport` passes the renderer a viewport per series on another axis,
  which WebGPU writes into that series' uniforms and Canvas projects with,
- hover hit tests each series in its own viewport, and reports its axes on the
  point, so `HoverPainter` labels each value on its own axis.

`placeAxes` lays the axes out around the plot area. Axes sharing an edge stack
outward in order, each as wide as its tick labels, measured as they change, and
its title. Only the primary axes draw gridlines, which would not line up
otherwise.

`LayeredDataSource` builds such a shape from several sources, one per layer,
such as the tables of a line and a scatter, or prices and volumes on axes of
their own. It prefixes series ids with their layer, forwards requests and
deltas, and gives each axis the title, ticks, scale, and range of the layers
on it.

## Theming

`PlotView` resolves a `PlotTheme` from the Deephaven chart CSS variables in
scope for its container, falling back to the `@deephaven/components` dark theme,
and applies the caller's overrides on top. It re-resolves when the page's styles
change and hands the result to both `AxisPainter` and the renderer. See
[theming.md](theming.md).

## What is not here yet

Hover on
plots under a CSS transform (the
cursor is mapped through the bounding client rect), scales on 3D axes, series
types beyond scatter, line, area, OHLC, candlestick, gantt, choropleth, pie,
and sankey,
map projections beyond Mercator and equirectangular, which a y scale and an
aspect ratio make, and 3D series types beyond scatter and line. The Deephaven backed data source lives in
the [plugin](../../../deephaven-plugin-gigaplot), not in this package.
