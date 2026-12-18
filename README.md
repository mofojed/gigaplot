# gigaplot

A GPU accelerated plotting library, and a [Deephaven](https://deephaven.io)
plugin that uses it to plot live, ticking tables with tens of millions of
rows.

**[Try the live demo](https://mofojed.github.io/gigaplot/)**, no install or
server needed.

> [!WARNING]
> gigaplot is experimental. Its APIs, Python functions, and rendering may
> change without notice.

![The gigaplot showcase dashboard in Deephaven: live candles, 50 million row lines, a 6 million point galaxy, stacked areas, market hours, and 3D plots](deephaven-plugin-gigaplot/_assets/showcase-dashboard.png)

gigaplot draws with WebGPU, and falls back to Canvas 2D where WebGPU is not
available. Sources and renderers can be swapped, and the library does not depend
on Deephaven. It supports scatter, line, area, OHLC, candlestick, gantt, and
choropleth plots in 2D, scatter and line plots in 3D, pie charts, and Sankey diagrams. 2D axes can use log, exponential, power,
Mercator, or business calendar scales, and plots can be layered, with a second y axis on
the right or a second x axis along the top.

## Why gigaplot

### Renderer agnostic

Renderers sit behind one `PlotRenderer` interface, and a plot picks the first
one in its preference list that the machine supports and that can draw every
series in it. WebGPU is the default, for the most performance, with Canvas 2D
as the fallback that runs everywhere. Data sources, axes, legends, and hover
never talk to a renderer directly, so a new renderer, such as SVG or WebGL,
[registers](packages/gigaplot/docs/architecture.md) without touching the rest
of the library.

### Performance

gigaplot aims to be the fastest plotting library in the browser, and ships
[a benchmark](packages/plot-benchmark) that holds it to that against Plotly,
uPlot, Lightweight Charts, ECharts, Chart.js, and deck.gl. With 10% of the
points replaced on every frame, from the
[recorded results](packages/plot-benchmark/RESULTS.md):

| 1 million points, FPS | gigaplot (WebGPU) | deck.gl | uPlot | Plotly (WebGL) | ECharts | Chart.js |
| --------------------- | ----------------: | ------: | ----: | -------------: | ------: | -------: |
| Scatter               |                60 |      60 |   2.7 |            2.7 |     1.8 |      1.0 |
| Scrolling line        |                60 |      60 |    60 |            2.6 |     4.8 |     10.0 |

At 10 million points, gigaplot is the fastest of them on both: 28 FPS on
scatter, about twice deck.gl, and 24 FPS on lines.

Speed per plot is only half of it on a dashboard. Browsers cap how many WebGL
contexts a page can have at once, about 16 in desktop Chrome and fewer on
mobile, and past that they drop the oldest, so the plots drawn first go blank.
Libraries that draw with WebGL, such as Plotly's WebGL traces and deck.gl,
create a context per plot and run into that limit. WebGPU has no such limit:
every gigaplot plot on a page shares
[one GPU device](packages/gigaplot/docs/architecture.md#webgpu-renderer), and
its canvas contexts are cheap views onto it, so a page can hold as many plots
as memory allows. The demo's 64 plots on one page are all drawn with WebGPU.

<p align="center">
  <img src="packages/gigaplot/docs/images/scatter-stress.gif" width="640" alt="A spiral galaxy of one million points, with 100,000 of them replaced on every frame, drawn with WebGPU at around 50 FPS">
</p>

### Live data

gigaplot is built for data that never stops changing. Sources describe what
changed as deltas, such as rows appended to the end, rows updated in place, or
old rows trimmed from the start, and the WebGPU renderer writes just those bytes
into the GPU buffers it already has instead of uploading every series again.
Redraws are coalesced into one animation frame, so a table ticking faster than
the screen refreshes still draws at most once per frame. In Deephaven, plots
of ticking tables keep up as rows arrive, including the downsampled ones.

### Downsampling

No screen can show 50 million points, so gigaplot is designed to draw only
what fits, at the resolution it fits. A data source decides how to reduce its
data for each zoom, pan, and resize, and that algorithm is yours to choose:

- **Client side**: pass a `Downsampler` to `StaticDataSource`. The bundled
  min/max downsampler draws exactly what every point would, and
  [LTTB](packages/gigaplot/docs/downsampling.md#lttbdownsampler) is included
  for a fixed point budget. Write your own with the same signature.
- **Server side**: a source can ask a server for data at the current viewport.
  The Deephaven plugin does this, aggregating the table on the server so the
  browser only receives a few rows per pixel, and takes a
  [Python function](deephaven-plugin-gigaplot/README.md#how-downsampling-works)
  for your own algorithm.

While new data loads, the plot never jumps or goes blank. Zooming in scales
the data it has like a picture, pixel for pixel, and fades the detailed data
in when it arrives. Zooming out hatches the edges that have not loaded yet.
[Zoom transitions](packages/gigaplot/docs/downsampling.md#zoom-transitions)
explains how.

<p align="center">
  <img src="packages/gigaplot/docs/images/downsampling-zoom.gif" width="720" alt="Zooming into a 20 million row table in Deephaven. Each zoom first scales up the coarse data, then fades in the detailed data from the server">
</p>

### Business time and range breaks

Markets close, but most plotting libraries keep drawing the time in between,
so nights, weekends, and holidays stretch across most of the axis as flat
lines. gigaplot's scales take them out. A business calendar scale knows the
time zone, the sessions of a day, including a lunch break, the business days,
and the holidays, including half days, and follows daylight saving. Each close
sits right beside the next open.

![The same six weeks of ticking prices on a clock time axis, where nights, weekends, and a holiday are long flat lines, and on a business calendar axis, where only trading sessions remain](packages/gigaplot/docs/images/market-hours.png)

The ticks follow the calendar too: round clock times within sessions when
zoomed in, then the opens of days, weeks, and months as the view widens, spaced
by business time so a weekend takes no room. Partway through the zoom below,
Friday the 16th sits next to Tuesday the 20th, with the weekend and Martin Luther King Jr. Day gone.

<p align="center">
  <img src="packages/gigaplot/docs/images/business-time-zoom.gif" width="800" alt="Zooming into ticking prices on a business calendar axis. The ticks go from weeks to days to times within sessions, and each session's close runs straight into the next open">
</p>

For anything else, a range break scale removes the ranges you give it, from a
list or from a function that generates them as the axis extends. Plots pan,
zoom, and downsample in positions along the scale, so breaks hold up on tables
of millions of rows, and the Deephaven plugin bins them by business time on the
server.

```tsx
const nyse = createBusinessCalendarScale({
  timeZone: "America/New_York",
  sessions: [["09:30", "16:00"]],
  holidays: ["2026-01-19"],
});

<Plot source={source} xScale={nyse} />;
```

```python
gp.line(prices, x="Timestamp", y="Price", x_scale=gp.calendar_scale("USNYSE_EXAMPLE"))
```

See [scales](packages/gigaplot/docs/scales.md) for log, exponential, and power
axes, and the
[plugin's market hours examples](deephaven-plugin-gigaplot/README.md#market-hours-and-other-scales).

### Layers and twin axes

Plots can be drawn on top of each other, such as trades over quotes, or volume
against an axis of its own beside the prices. Every axis zooms and pans with
the others, and each layer is downsampled on its own.

```ts
import { LayeredDataSource } from "gigaplot";

const source = new LayeredDataSource(
  [{ source: prices }, { source: volumes, yAxis: "volume" }],
  { axes: { volume: { side: "right", label: "Volume" } } },
);
```

```python
gp.layer(
    gp.candlestick(bars, x="Timestamp", open="Open", high="High", low="Low", close="Close"),
    gp.area(bars, x="Timestamp", y="Volume", y_axis="right", y_title="Volume"),
)
```

See the
[plugin's layering examples](deephaven-plugin-gigaplot/README.md#layers-and-twin-axes).

### Maps

Choropleths color the regions of a map, such as counties or countries, by a
value each. Outlines are triangulated and uploaded once, so a ticking table
only uploads its values: every US county ticking ten times a second sends a
few kilobytes a frame to the GPU. Maps too detailed to draw whole are
downsampled like any other plot. Outlines are simplified to the pixel without
opening cracks between neighbours, and regions too small to see merge into
cells of about a pixel, colored by their mean, so a million hexagons zoomed out
draw as about as many squares as there are pixels, and resolve as you zoom in.
A Mercator axis and an aspect ratio keep shapes true, and points and lines can
be layered over the map.

```ts
import {
  ChoroplethDataSource,
  createMercatorScale,
  regionGeometryFromGeoJSON,
} from "gigaplot";

const { geometry, ids } = regionGeometryFromGeoJSON(countries, {
  nameKey: "name",
  unwrapLongitude: true,
});
const source = new ChoroplethDataSource(
  [{ id: "gdp", name: "GDP", geometry, values }],
  { yScale: createMercatorScale() },
);
// Recolors the same outlines
source.setValues("gdp", nextValues);
```

```python
gp.choropleth(rates, locations="Fips", color="Rate", geojson=counties, name_key="name")
```

See [downsampling](packages/gigaplot/docs/downsampling.md#choroplethdownsampler-default-for-choropleth)
and the [plugin's map examples](deephaven-plugin-gigaplot/README.md#choropleth-maps).

### Pie charts

Pies show each category's share of a total, with a slice per label, ordered
largest first. In Deephaven, values are summed per category on the server, so
a table of any size sends one row per slice, and the largest `max_slices` are
drawn with the rest totalled in one. A ticking table redraws the pie live, and
each label keeps its color as its slice grows, shrinks, and changes place.

```ts
import { PieDataSource, PiePlot } from "gigaplot";

const source = new PieDataSource([
  { id: "pop", name: "Population", labels: ["Asia", "Africa"], values: [4753, 1460] },
]);

<PiePlot source={source} hole={0.5} textInfo={["label", "percent"]} />;

// Redraws the pie, each label in the same color
source.setSlices("pop", ["Asia", "Africa", "Europe"], [4760, 1470, 742]);
```

```python
gp.pie(trades, names="Exchange", values="Size", hole=0.5)
```

See the [plugin's pie examples](deephaven-plugin-gigaplot/README.md#pie-charts).

### Sankey diagrams

Sankey diagrams show flows between categories, with a node per category and a
band per link, as wide as its flow. Links chain through nodes that are both a
target and a source, so steps draw as columns left to right. In Deephaven,
values are summed per link on the server, so a table of any size sends one row
per link. A ticking table redraws the diagram live, and each node keeps its
color as it grows, shrinks, and moves.

```ts
import { SankeyDataSource, SankeyPlot } from "gigaplot";

const source = new SankeyDataSource([
  {
    id: "energy",
    name: "TWh",
    sources: ["Gas", "Gas", "Electricity"],
    targets: ["Electricity", "Heating", "Homes"],
    values: [160, 210, 135],
  },
]);

<SankeyPlot source={source} nodeAlign="justify" />;

// Lays the diagram out again, each node in the same color
source.setLinks("energy", ["Gas", "Wind"], ["Electricity", "Electricity"], [150, 90]);
```

```python
gp.sankey(steps, source="From", target="To", value="Shares")
```

See the [plugin's Sankey examples](deephaven-plugin-gigaplot/README.md#sankey-diagrams).

## Gallery

From the [demo app](packages/gigaplot-demo), which runs with `npm start` and
needs no server. It is also [published](https://mofojed.github.io/gigaplot/),
where you can [play Doom in a plot](https://mofojed.github.io/gigaplot/#doom),
or [Scorched Earth](https://mofojed.github.io/gigaplot/#scorched-earth), run
by the plot's click, hover, viewport, and legend events.

<table>
  <tr>
    <td align="center" width="33%">
      <img src="packages/gigaplot/docs/images/candlestick.png" alt="Candlestick bars with a moving average"><br>
      Candlestick
    </td>
    <td align="center" width="33%">
      <img src="packages/gigaplot/docs/images/stacked-area.png" alt="Three stacked areas"><br>
      Stacked area
    </td>
    <td align="center" width="33%">
      <img src="packages/gigaplot/docs/images/line.png" alt="Sine and cosine line series"><br>
      Line
    </td>
  </tr>
  <tr>
    <td align="center" width="33%">
      <img src="packages/gigaplot/docs/images/line-3d.png" alt="Two Lorenz attractors and a helix in 3D"><br>
      Line 3D
    </td>
    <td align="center" width="33%">
      <img src="packages/gigaplot/docs/images/ripple-3d.png" alt="Waves rippling from two drops, as a wireframe of 3D lines"><br>
      Ripple 3D
    </td>
    <td align="center" width="33%">
      <img src="packages/gigaplot/docs/images/star-field.png" alt="A ticking 3D star field, with points sized by perspective"><br>
      Star field
    </td>
  </tr>
  <tr>
    <td align="center" width="33%">
      <img src="packages/gigaplot/docs/images/scatter-3d.png" alt="Three clusters of points in 3D"><br>
      Scatter 3D
    </td>
    <td align="center" width="33%">
      <img src="packages/gigaplot/docs/images/log-scale.png" alt="Growth on linear and log axes"><br>
      Log scale
    </td>
    <td align="center" width="33%">
      <img src="packages/gigaplot/docs/images/many.png" alt="A grid of 64 plots of every kind"><br>
      64 plots on one page
    </td>
  </tr>
</table>

## Install

The library is on [npm](https://www.npmjs.com/package/gigaplot):

```bash
npm install gigaplot
```

The Deephaven plugin is on
[PyPI](https://pypi.org/project/deephaven-plugin-gigaplot/). Install it in
the Python environment of your Deephaven server, and restart the server:

```bash
pip install deephaven-plugin-gigaplot
```

See the [library README](packages/gigaplot/README.md) and the
[plugin README](deephaven-plugin-gigaplot/README.md) to get started with
each.

## In this repository

This repository is an npm workspace containing:

- [packages/gigaplot](packages/gigaplot): the `gigaplot` plotting library
- [packages/gigaplot-demo](packages/gigaplot-demo): a standalone demo app,
  no Deephaven server required
- [packages/plot-benchmark](packages/plot-benchmark): raw rendering
  performance of gigaplot against Plotly, uPlot, Lightweight Charts, ECharts,
  Chart.js, and deck.gl
- [deephaven-plugin-gigaplot](deephaven-plugin-gigaplot): a `deephaven.ui`
  element plugin that plots tables with gigaplot, downsampling them on the
  server
- [plans](plans): plans for upcoming work

## Prerequisites

- Node.js 24 and npm. With [nvm](https://github.com/nvm-sh/nvm), run
  `nvm install 24`.
- A browser with WebGPU, such as a recent Chrome or Edge, for the GPU
  renderer. Other browsers use the Canvas 2D renderer.
- For the Deephaven plugin only: Python 3.12 and Java 17 or later.

## Getting started

```bash
git clone https://github.com/mofojed/gigaplot.git
cd gigaplot
npm install
npx playwright install chromium   # once, for the e2e tests

npm start          # runs the demo at http://localhost:9020/gigaplot/
npm run benchmark  # runs the benchmark at http://localhost:9030/
npm test           # unit tests
npm run e2e        # Playwright tests against the demo and benchmark
npm run build      # builds every package
```

Run npm commands from the repository root, not from a package.

See the [plugin README](deephaven-plugin-gigaplot/README.md) to build the
Deephaven plugin, install it, and run it in a server.

## Documentation

- [Library README](packages/gigaplot/README.md): usage, data sources,
  scales, and theming
- [Architecture](packages/gigaplot/docs/architecture.md),
  [data sources](packages/gigaplot/docs/data-sources.md),
  [downsampling](packages/gigaplot/docs/downsampling.md),
  [scales](packages/gigaplot/docs/scales.md), and
  [theming](packages/gigaplot/docs/theming.md)
- [Plugin README](deephaven-plugin-gigaplot/README.md): Python API, examples,
  and the downsampling protocol
- [Plotly Express parity plan](plans/plotly-express-parity.md): features of
  `deephaven.plot.express` that the plugin does not have yet

## Contributing

[AGENTS.md](AGENTS.md) describes the layout, validation, formatting, and
conventions, and applies to people as much as to coding agents. Agent skills
for the library and the plugin are in [.github/skills](.github/skills).

Commit messages follow
[Conventional Commits](https://www.conventionalcommits.org/), such as
`fix(view): draw plots whose bounds arrive while the renderer initializes`.
Releases compute versions and changelogs from them, as described in
[RELEASE.md](RELEASE.md).

## License

[Apache License 2.0](LICENSE)
