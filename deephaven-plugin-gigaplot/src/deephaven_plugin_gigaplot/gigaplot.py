from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any, Callable, Literal, Mapping, Sequence, TypedDict, Union

from deephaven import agg, merge, new_table, ui
from deephaven import updateby as uby
from deephaven.column import string_col
from deephaven.table import Table
from deephaven.time import to_j_duration, to_j_instant
from deephaven.ui.elements import FunctionElement

from .scales import MercatorScale, Scale, ScaleLike, _parse_scale
from .downsample import (
    Downsampler,
    Viewport,
    _ohlc_columns,
    area_bounds,
    bounds,
    downsample as downsample_table,
    gantt_bounds,
    ohlc_bounds,
)

__all__ = [
    "Animation",
    "Axis",
    "AxisRef",
    "AxisSide",
    "Camera",
    "ClickHandler",
    "Fill",
    "GradientStop",
    "LegendClickHandler",
    "LegendPosition",
    "LinearGradient",
    "PieDirection",
    "PieTextPart",
    "Plot",
    "PointScaling",
    "RelayoutHandler",
    "SankeyNodeAlign",
    "TooltipPart",
    "Wheel",
    "area",
    "Projection",
    "axis",
    "candlestick",
    "choropleth",
    "gantt",
    "layer",
    "line",
    "line3d",
    "linear_gradient",
    "ohlc",
    "pie",
    "sankey",
    "scatter",
    "scatter3d",
]

_VIEWPORT_KEYS = ("x_min", "x_max", "x_bin", "y_min", "y_max", "y_bin")
_ORIGIN_KEYS = ("x_origin", "y_origin")

SeriesType = Literal[
    "line",
    "scatter",
    "area",
    "ohlc",
    "candlestick",
    "gantt",
    "choropleth",
    "pie",
    "sankey",
    "scatter3d",
    "line3d",
]

# Must match the columns TableDataSource.ts reads for gantt plots
_GANTT_ROW = "__GigaplotRow"
_GANTT_GROUP = "__GigaplotGroup"

# Must match GEOJSON_COLUMN in ChoroplethTableSource.ts
_GEOJSON_COLUMN = "GeoJSON"

# Must match PIE_LABEL_COLUMN and PIE_VALUE_COLUMN in PieTableSource.ts
_PIE_LABEL = "__GigaplotLabel"
_PIE_VALUE = "__GigaplotValue"
_PIE_TOTAL = "__GigaplotTotal"
_PIE_COUNT = "__GigaplotCount"
_PIE_SHOWN_TOTAL = "__GigaplotShownTotal"
_PIE_SHOWN_COUNT = "__GigaplotShownCount"

PieDirection = Literal["clockwise", "counterclockwise"]
"""Which way a pie's slices follow each other from the first."""

_PIE_DIRECTIONS = ("clockwise", "counterclockwise")

PieTextPart = Literal["label", "value", "percent"]
"""A part of the text written on each slice of a pie."""

_PIE_TEXT_PARTS = ("label", "value", "percent")

# Must match SANKEY_SOURCE_COLUMN, SANKEY_TARGET_COLUMN, and
# SANKEY_VALUE_COLUMN in SankeyTableSource.ts
_SANKEY_SOURCE = "__GigaplotSource"
_SANKEY_TARGET = "__GigaplotTarget"
_SANKEY_VALUE = "__GigaplotValue"

SankeyNodeAlign = Literal["justify", "left", "right", "center"]
"""Which column each node of a Sankey diagram goes in."""

_SANKEY_NODE_ALIGNS = ("justify", "left", "right", "center")

Projection = Literal["mercator", "equirectangular"]
"""
How a choropleth's longitudes and latitudes are placed: "mercator", as web
maps are, or "equirectangular", latitude straight up.
"""

_PROJECTIONS = ("mercator", "equirectangular")

TooltipPart = Literal["box", "markers", "guides", "x_axis_label", "y_axis_labels"]
"""A part of what is drawn while hovering a plot."""

LegendPosition = Literal["overlay", "right"]
"""Where the legend is drawn: over the top of the plot, or beside it."""

_LEGEND_POSITIONS = ("overlay", "right")

Wheel = Literal["zoom", "pan"]
"""
What the mouse wheel does: "zoom" about the cursor, or "pan", which scrolls
the plot like a long document and zooms with ctrl or cmd held.
"""

_WHEELS = ("zoom", "pan")

Animation = bool | int | float
"""
Whether what a plot draws moves to its new place when the table changes,
rather than jumping: True for the default duration, False for none, or how
long it takes, in milliseconds.
"""


ClickHandler = Callable[[dict[str, Any]], Any]
"""
Called with a dict describing a click on a plot. Instants in it are Java
Instants.
"""

LegendClickHandler = Callable[[dict[str, Any]], Any]
"""
Called with a dict describing a click on a legend entry. Returning False
keeps the series as they are.
"""

RelayoutHandler = Callable[[dict[str, Any]], Any]
"""
Called with the range each axis of a plot shows, as ``[min, max]`` by axis
name, once a zoom, pan, or reset settles.
"""

# Keys of an event from the client whose strings are Instants, sent as epoch
# nanoseconds, which a float cannot hold exactly
_INSTANT_KEYS = frozenset(("x", "y", "x_end", "open", "high", "low", "close", "value"))


def _from_client_value(value: Any) -> Any:
    return to_j_instant(int(value)) if isinstance(value, str) else value


def _from_client_point(point: dict[str, Any]) -> dict[str, Any]:
    return {
        key: _from_client_value(value) if key in _INSTANT_KEYS else value
        for key, value in point.items()
    }


def _from_client_click(event: dict[str, Any]) -> dict[str, Any]:
    return {
        **_from_client_point(event),
        "points": [_from_client_point(point) for point in event.get("points", [])],
    }


def _from_client_relayout(event: dict[str, Any]) -> dict[str, Any]:
    return {
        axis_id: [_from_client_value(value) for value in axis_range]
        for axis_id, axis_range in event.items()
    }


def _from_client_event(event: dict[str, Any]) -> dict[str, Any]:
    return dict(event)


def _check_handler(name: str, handler: Any) -> None:
    if handler is not None and not callable(handler):
        raise ValueError(f"{name} must be callable, got {handler!r}")


def _client_handler(
    handler: Callable[[dict[str, Any]], Any] | None,
    convert: Callable[[dict[str, Any]], dict[str, Any]],
) -> Callable[[dict[str, Any]], bool | None] | None:
    """
    Wraps a handler for the client: converts what it is sent, and returns
    only False, which a legend click reads as keeping the series as they
    are, since anything else returned would have to be sent back as JSON.
    """
    if handler is None:
        return None

    def call(event: dict[str, Any]) -> bool | None:
        return False if handler(convert(event)) is False else None

    return call


@dataclass(frozen=True)
class _Events:
    """The event handlers of a plot."""

    on_click: ClickHandler | None = None
    on_legend_click: LegendClickHandler | None = None
    on_relayout: RelayoutHandler | None = None


def _parse_animation(animation: Animation | None) -> bool | float | None:
    if animation is None or isinstance(animation, bool):
        return animation
    if not isinstance(animation, (int, float)) or not animation >= 0:
        raise ValueError(
            f"animation must be True, False, or a duration in milliseconds, got {animation!r}"
        )
    return float(animation)


# Must match TOOLTIP_PARTS in tooltipOptions.ts
_TOOLTIP_PARTS = ("box", "markers", "guides", "x_axis_label", "y_axis_labels")

GroupNorm = Literal["fraction", "percent"]
"""How stacked areas are normalized: to a fraction of 1, or a percent of 100."""

_GROUPNORMS = ("fraction", "percent")

_GRADIENT_DIRECTIONS = ("vertical", "horizontal")

_GRADIENT_UNITS = ("plot", "data")

_GRADIENT_STOP_KEYS = ("offset", "color", "opacity")


class GradientStop(TypedDict, total=False):
    """A color at one position along a gradient. Every key is optional."""

    offset: float
    """
    Where the color sits, in the gradient's units. Stops without one are
    spaced evenly from 0 to 1, which only makes sense in plot units.
    """
    color: str
    """A CSS color. Defaults to the series color."""
    opacity: float
    """Multiplies the color's alpha, from 0 to 1. Defaults to 1."""


class LinearGradient(TypedDict):
    """A fill that blends between colors along one axis. Make one with :func:`linear_gradient`."""

    type: Literal["linear"]
    stops: list[GradientStop]
    direction: Literal["vertical", "horizontal"]
    units: Literal["plot", "data"]


Fill = Union[str, LinearGradient]
"""How an area is filled: a CSS color, or a gradient."""


def linear_gradient(
    stops: Sequence[str | GradientStop],
    direction: Literal["vertical", "horizontal"] = "vertical",
    units: Literal["plot", "data"] = "plot",
) -> LinearGradient:
    """
    A fill for an area plot that blends between colors along one axis. Beyond
    the first and last stops, the fill keeps their colors.

    Colors are blended without premultiplying alpha, so fade a color out with
    ``{"opacity": 0}`` rather than ``"transparent"``, which is transparent
    black and greys the color on the way.

    Examples:
        The series color fading out towards the bottom of the plot::

            linear_gradient([{"opacity": 0.8}, {"opacity": 0}])

        Green above zero and red below, with a hard edge at zero::

            linear_gradient(
                [{"offset": 0, "color": "red"}, {"offset": 0, "color": "green"}],
                units="data",
            )

    Args:
        stops: The colors, in order. Each is a CSS color, or a
            :class:`GradientStop` to set its offset or opacity, or to use the
            series color by leaving out ``color``.
        direction: "vertical" varies the color with y, and "horizontal" with x.
        units: What stop offsets measure. "plot" spans the plot area, from 0 at
            the top, or left, to 1 at the bottom, or right, so the gradient
            stays put while panning. "data" places stops at values on the
            axis, so the gradient moves with the data, and every stop needs an
            offset.

    Returns:
        The gradient, to pass as an area's ``fill``.
    """
    if direction not in _GRADIENT_DIRECTIONS:
        raise ValueError(
            f"direction must be one of {list(_GRADIENT_DIRECTIONS)}, got {direction!r}"
        )
    if units not in _GRADIENT_UNITS:
        raise ValueError(f"units must be one of {list(_GRADIENT_UNITS)}, got {units!r}")
    if isinstance(stops, (str, Mapping)):
        raise ValueError(f"stops must be a sequence of stops, got {stops!r}")
    parsed: list[GradientStop] = []
    for stop in stops:
        if isinstance(stop, str):
            parsed.append({"color": stop})
        elif isinstance(stop, Mapping):
            unknown = [key for key in stop if key not in _GRADIENT_STOP_KEYS]
            if unknown:
                raise ValueError(
                    f"Unknown gradient stop keys {unknown}; expected some of {list(_GRADIENT_STOP_KEYS)}"
                )
            parsed_stop: GradientStop = {}
            if stop.get("offset") is not None:
                parsed_stop["offset"] = float(stop["offset"])
            if stop.get("color") is not None:
                parsed_stop["color"] = str(stop["color"])
            if stop.get("opacity") is not None:
                parsed_stop["opacity"] = min(1.0, max(0.0, float(stop["opacity"])))
            parsed.append(parsed_stop)
        else:
            raise ValueError(
                f"A gradient stop must be a color or a GradientStop, got {stop!r}"
            )
    if not parsed:
        raise ValueError("A gradient needs at least one stop")
    if units == "data" and any("offset" not in stop for stop in parsed):
        raise ValueError("Every stop of a gradient in data units needs an offset")
    return {"type": "linear", "stops": parsed, "direction": direction, "units": units}


class Camera(TypedDict, total=False):
    """
    Where a 3D plot is viewed from. The camera orbits the center of the plot's
    box, which is scaled to a cube with z up. Every key is optional.
    """

    azimuth: float
    """
    Degrees around the z axis, counterclockwise from +x looking down. -90
    looks along +y, with x to the right. Defaults to -60.
    """
    elevation: float
    """Degrees above the x-y plane, from -90 to 90. Defaults to 25."""
    distance: float
    """
    Distance from the center of the box in half box widths, so below 1 is
    inside it. Defaults to the distance that fits the box in view.
    """
    fov: float
    """Vertical field of view in degrees. Defaults to 35."""


_CAMERA_KEYS = ("azimuth", "elevation", "distance", "fov")

PointScaling = Literal["fixed", "perspective"]
"""
How 3D points are sized: "fixed" draws each at its size, and "perspective"
scales them with distance, so nearer points look bigger.
"""

_POINT_SCALINGS = ("fixed", "perspective")


def _parse_fill(fill: Any) -> Fill | None:
    if fill is None or isinstance(fill, str):
        return fill
    if isinstance(fill, Mapping) and fill.get("type") == "linear":
        # Validated again, since a gradient can be written by hand
        return linear_gradient(
            fill.get("stops", []),
            fill.get("direction", "vertical"),
            fill.get("units", "plot"),
        )
    raise ValueError(f"fill must be a color or a linear_gradient, got {fill!r}")


def _parse_fills(
    fill: Fill | Sequence[Fill | None] | None, count: int
) -> tuple[Fill | None, ...] | None:
    """One fill for every series, or a fill per series, or None for the defaults."""
    if fill is None:
        return None
    if isinstance(fill, (str, Mapping)):
        return (_parse_fill(fill),) * count
    if not isinstance(fill, Sequence):
        raise ValueError(
            f"fill must be a color, a linear_gradient, or a sequence of them, got {fill!r}"
        )
    fills = tuple(_parse_fill(each) for each in fill)
    if len(fills) != count:
        raise ValueError(
            f"fill has {len(fills)} entries for {count} y columns; pass one fill, or one per column"
        )
    return fills


def _stack_areas(table: Table, y: Sequence[str], groupnorm: GroupNorm | None) -> Table:
    """
    Replaces each y column with the running total of the columns up to it,
    so each area can be drawn on the one before it. Done on the server, before
    downsampling, so a bin keeps the same rows of every total and neighbouring
    areas meet exactly. Missing values count as zero, as in plotly.
    """
    values = [
        f"(isNull({column}) || Double.isNaN((double) {column}) ? 0.0 : (double) {column})"
        for column in y
    ]
    totals = [" + ".join(values[: i + 1]) for i in range(len(y))]
    if groupnorm is not None:
        scale = "100.0" if groupnorm == "percent" else "1.0"
        totals = [f"({total}) * {scale} / ({totals[-1]})" for total in totals]
    temporary = [f"__GigaplotStack{i}" for i in range(len(y))]
    return (
        table.update_view(
            [f"{name} = {total}" for name, total in zip(temporary, totals)]
        )
        .update_view([f"{column} = {name}" for column, name in zip(y, temporary)])
        .drop_columns(temporary)
    )


def _parse_tooltip(tooltip: bool | Sequence[TooltipPart]) -> bool | list[str]:
    """Rejects unknown parts here, where the mistake was made, rather than in the browser."""
    if isinstance(tooltip, bool):
        return tooltip
    if isinstance(tooltip, str):
        raise ValueError(
            f"tooltip must be a bool or a sequence of parts, got {tooltip!r}"
        )
    parts = list(tooltip)
    unknown = [part for part in parts if part not in _TOOLTIP_PARTS]
    if unknown:
        raise ValueError(
            f"Unknown tooltip parts {unknown}; expected some of {list(_TOOLTIP_PARTS)}"
        )
    return parts


def _parse_origin(key: str, value: Any) -> int:
    """Origins are epoch nanoseconds, kept as exact ints since a float would round them."""
    if isinstance(value, bool) or not isinstance(value, (int, float, str)):
        raise ValueError(f"Viewport {key} must be an integer, got {value!r}")
    if isinstance(value, float) and not value.is_integer():
        raise ValueError(f"Viewport {key} must be an integer, got {value!r}")
    return int(value)


def _parse_viewport(params: dict[str, Any]) -> Viewport:
    """Keeps only known keys from the client, as numbers, so nothing else reaches a formula."""
    viewport: dict[str, float | int] = {}
    for key in _VIEWPORT_KEYS:
        value = params.get(key)
        if value is not None:
            viewport[key] = float(value)
    for key in _ORIGIN_KEYS:
        value = params.get(key)
        if value is not None:
            viewport[key] = _parse_origin(key, value)
    if "x_bin" not in viewport:
        raise ValueError("Viewport is missing x_bin")
    return viewport  # type: ignore[return-value]


def _as_list(columns: str | Sequence[str]) -> list[str]:
    return [columns] if isinstance(columns, str) else list(columns)


_OHLC_ROLES = ("Open", "High", "Low", "Close")


def _unique_ohlc(
    table: Table, x: str, ohlc: tuple[tuple[str, ...], ...]
) -> tuple[Table, tuple[tuple[str, ...], ...]]:
    """
    Gives every role of every bar series a column of its own. Plotting raw
    prices as candles uses one column for all four roles, but a downsampled
    table needs four columns to hold a bin's open, high, low, and close.
    Repeats are aliased with formula columns, so nothing is copied. Closes go
    first so they keep their names, which name the series.
    """
    roles = [list(columns) for columns in ohlc]
    seen = {x}
    aliases = []
    for role in (3, 0, 1, 2):
        for i, column in enumerate(roles[role]):
            if column in seen:
                alias = f"__Gigaplot{_OHLC_ROLES[role]}{i}"
                aliases.append(f"{alias} = {column}")
                roles[role][i] = alias
            else:
                seen.add(column)
    unique = tuple(tuple(columns) for columns in roles)
    return (table.update_view(aliases) if aliases else table), unique


AxisSide = Literal["left", "right", "top", "bottom"]
"""The edge of the plot an axis is drawn along."""

_X_SIDES = ("bottom", "top")
_Y_SIDES = ("left", "right")

# Sides an axis can be named by, and the axis each one names
_SIDE_AXES = {"bottom": "x", "top": "x2", "left": "y", "right": "y2"}


@dataclass(frozen=True)
class Axis:
    """Settings for an axis of a plot. Make one with :func:`axis`."""

    side: AxisSide | None = None
    title: str | None = None
    scale: ScaleLike = None


AxisRef = Union[str, Axis]
"""
An axis to draw a plot against: a side, such as ``"right"``, for the axis
along it, a name of your own, or an :class:`Axis`.
"""


def axis(
    side: AxisSide | None = None,
    title: str | None = None,
    scale: ScaleLike = None,
) -> Axis:
    """
    Settings for an axis, to draw a plot against with ``x_axis`` or
    ``y_axis``, or to configure an axis by name with :func:`layer`.

    Args:
        side: The edge to draw the axis along: "left" or "right" for a y axis,
            and "bottom" or "top" for an x axis. Defaults to the left and
            bottom for the first y and x axes, and to the right and top for
            the rest. Axes sharing an edge are drawn side by side.
        title: Title of the axis. Defaults to the first title a plot on it
            gives, and then to its first plot's column. Pass an empty string to
            hide it.
        scale: How values map to positions along the axis, as ``x_scale`` and
            ``y_scale`` take. Defaults to the scale its plots give it.

    Returns:
        The axis settings.
    """
    if side is not None and side not in _SIDE_AXES:
        raise ValueError(
            f"side must be one of {list(_SIDE_AXES)} or None, got {side!r}"
        )
    return Axis(side, title, scale)


@dataclass(frozen=True)
class _Layer:
    """One plot call: a table, its columns, and the axes it is drawn against."""

    table: Table
    x: str
    type: SeriesType
    # Exactly one of y, for line, scatter, area, and gantt plots, and ohlc,
    # the open, high, low, and close columns of bars, is set. A gantt plot's y
    # is its one category column, and x where its bars start.
    y: tuple[str, ...] | None
    ohlc: tuple[tuple[str, ...], ...] | None
    x_axis: AxisRef | None
    y_axis: AxisRef | None
    x_title: str | None
    y_title: str | None
    x_scale: ScaleLike
    y_scale: ScaleLike
    downsample: bool | Downsampler
    stacked: bool = False
    groupnorm: GroupNorm | None = None
    fill: tuple[Fill | None, ...] | None = None
    # Where a gantt plot's bars end, and the column splitting them into series
    x_end: str | None = None
    by: str | None = None
    # A gantt plot's row labels, if not y, how its bars look, and where it starts
    y_label: str | None = None
    bar_labels: bool = False
    bar_height: float | None = None
    bar_heights: Mapping[str, float] | None = None
    color_map: Mapping[str, str] | None = None
    visible_rows: int | None = None
    visible_span: float | None = None
    # A choropleth's regions: GeoJSON as JSON text, or a URL the browser
    # fetches, how features are matched and named, and how they are drawn.
    # Its values are in y, and x is its location column.
    geojson_text: str | None = None
    geojson_url: str | None = None
    feature_id_key: str = "id"
    name_key: str | None = None
    unwrap_longitude: bool = False
    color_scale: tuple[str, ...] | None = None
    range_color: tuple[float, float] | None = None
    border_color: str | None = None
    border_width: float | None = None


@dataclass(frozen=True)
class _ResolvedAxis:
    side: AxisSide
    title: str | None
    scale: Scale | None


@dataclass(frozen=True)
class _ResolvedPlot:
    """A plot with every axis named, placed, titled, and scaled."""

    layers: tuple[tuple[_Layer, str, str], ...]
    axes: tuple[tuple[str, _ResolvedAxis], ...]
    title: str | None
    tooltip: bool | list[str]
    legend_position: LegendPosition
    wheel: Wheel | None
    animation: Animation | None
    events: _Events


def _parse_axis_scale(axis_id: str, dimension: str, scale: ScaleLike) -> Scale | None:
    parsed = _parse_scale(scale, dimension)
    if parsed is not None and dimension == "y" and parsed.supports_instants:
        raise ValueError(
            f"Calendar and break scales only fit x axes, not y axis {axis_id!r}"
        )
    return parsed


def _resolve_plot(plot: Plot) -> _ResolvedPlot:
    """
    Names every axis the layers are drawn against, and settles each axis'
    side, title, and scale: from the plot's ``x_axes`` and ``y_axes``, then an
    :class:`Axis` a layer passes, then the first layer on it that sets one.
    """
    dimensions: dict[str, str] = {}
    sides: dict[str, AxisSide] = {}
    settings: dict[str, Axis] = {}
    anonymous: dict[int, str] = {}

    def name(ref: AxisRef | None, dimension: str) -> str:
        if ref is None:
            axis_id = dimension
        elif isinstance(ref, Axis):
            # The same Axis passed to several layers is one axis
            axis_id = anonymous.get(id(ref), "")
            if not axis_id:
                axis_id = f"{dimension}-axis-{len(anonymous) + 1}"
                anonymous[id(ref)] = axis_id
                settings[axis_id] = ref
        elif isinstance(ref, str) and ref:
            if ref in _SIDE_AXES:
                if ref not in (_X_SIDES if dimension == "x" else _Y_SIDES):
                    raise ValueError(
                        f"A {dimension} axis cannot be on the {ref}; use "
                        f"{' or '.join(repr(s) for s in (_X_SIDES if dimension == 'x' else _Y_SIDES))}"
                    )
                axis_id = _SIDE_AXES[ref]
                sides.setdefault(axis_id, ref)
            else:
                axis_id = ref
        else:
            raise ValueError(
                f"{dimension}_axis must be a side, an axis name, or an axis(), got {ref!r}"
            )
        known = dimensions.setdefault(axis_id, dimension)
        if known != dimension:
            raise ValueError(f"Axis {axis_id!r} cannot be both an x and a y axis")
        return axis_id

    named = tuple(
        (layer, name(layer.x_axis, "x"), name(layer.y_axis, "y"))
        for layer in plot.layers
    )
    for dimension, configured in (("x", plot.x_axes), ("y", plot.y_axes)):
        for axis_id, settings_for in configured.items():
            if not isinstance(settings_for, Axis):
                raise ValueError(
                    f"{dimension}_axes[{axis_id!r}] must be an axis(), got {settings_for!r}"
                )
            if dimensions.get(axis_id) != dimension:
                raise ValueError(
                    f"{dimension}_axes names {axis_id!r}, which no plot is drawn against as a {dimension} axis"
                )
            settings[axis_id] = settings_for

    axes: dict[str, _ResolvedAxis] = {}
    for axis_id, dimension in dimensions.items():
        is_x = dimension == "x"
        on_axis = [
            layer for layer, x_id, y_id in named if (x_id if is_x else y_id) == axis_id
        ]
        configured = settings.get(axis_id)
        side = configured.side if configured is not None else None
        if side is not None and side not in (_X_SIDES if is_x else _Y_SIDES):
            raise ValueError(f"A {dimension} axis cannot be on the {side}")
        if side is None:
            side = sides.get(axis_id)
        if side is None:
            side = (
                ("bottom" if is_x else "left")
                if axis_id == dimension
                else ("top" if is_x else "right")
            )
        title = configured.title if configured is not None else None
        if title is None:
            title = next(
                (
                    layer_title
                    for layer_title in (
                        layer.x_title if is_x else layer.y_title for layer in on_axis
                    )
                    if layer_title is not None
                ),
                None,
            )
        scale = (
            _parse_axis_scale(axis_id, dimension, configured.scale)
            if configured is not None and configured.scale is not None
            else None
        )
        if scale is None:
            layer_scales = [
                _parse_axis_scale(
                    axis_id, dimension, layer.x_scale if is_x else layer.y_scale
                )
                for layer in on_axis
            ]
            given = [each for each in layer_scales if each is not None]
            if any(each.spec() != given[0].spec() for each in given[1:]):
                raise ValueError(
                    f"Plots on axis {axis_id!r} give it different scales; set one with axis(scale=...)"
                )
            scale = given[0] if given else None
        axes[axis_id] = _ResolvedAxis(side, title, scale)

    tooltip = plot.tooltip if plot.tooltip is not None else True
    legend_position = (
        plot.legend_position if plot.legend_position is not None else "overlay"
    )
    if legend_position not in _LEGEND_POSITIONS:
        raise ValueError(
            f"legend_position must be one of {list(_LEGEND_POSITIONS)}, got {legend_position!r}"
        )
    if plot.wheel is not None and plot.wheel not in _WHEELS:
        raise ValueError(f"wheel must be one of {list(_WHEELS)}, got {plot.wheel!r}")
    animation = _parse_animation(plot.animation)
    _check_handler("on_click", plot.on_click)
    _check_handler("on_legend_click", plot.on_legend_click)
    _check_handler("on_relayout", plot.on_relayout)
    return _ResolvedPlot(
        layers=named,
        axes=tuple(axes.items()),
        title=plot.title,
        tooltip=_parse_tooltip(tooltip),
        legend_position=legend_position,
        wheel=plot.wheel,
        animation=animation,
        events=_Events(plot.on_click, plot.on_legend_click, plot.on_relayout),
    )


class Plot(FunctionElement):
    """
    A 2D plot of one or more layers, as :func:`line`, :func:`scatter`,
    :func:`area`, :func:`ohlc`, :func:`candlestick`, :func:`gantt`,
    :func:`choropleth`, and :func:`layer` make.
    Render it like any other element, or layer it with others.
    """

    def __init__(
        self,
        layers: Sequence[_Layer],
        x_axes: Mapping[str, Axis] | None = None,
        y_axes: Mapping[str, Axis] | None = None,
        title: str | None = None,
        tooltip: bool | Sequence[TooltipPart] | None = None,
        legend_position: LegendPosition | None = None,
        key: str | None = None,
        wheel: Wheel | None = None,
        animation: Animation | None = None,
        on_click: ClickHandler | None = None,
        on_legend_click: LegendClickHandler | None = None,
        on_relayout: RelayoutHandler | None = None,
    ):
        self.layers = tuple(layers)
        self.x_axes = dict(x_axes or {})
        self.y_axes = dict(y_axes or {})
        self.title = title
        self.tooltip = tooltip
        self.legend_position = legend_position
        self.wheel = wheel
        self.animation = animation
        self.on_click = on_click
        self.on_legend_click = on_legend_click
        self.on_relayout = on_relayout
        if not self.layers:
            raise ValueError("A plot needs at least one layer")
        # Resolved now, so mistakes are reported where they were made
        resolved = _resolve_plot(self)
        super().__init__(
            "deephaven_plugin_gigaplot.gigaplot.Plot",
            # Each layer uses hooks, so a plot with another number of layers
            # is rendered afresh
            lambda: _layered(resolved, key=f"layers-{len(resolved.layers)}"),
            key=key,
        )


def layer(
    *plots: Plot,
    x_axes: Mapping[str, Axis] | None = None,
    y_axes: Mapping[str, Axis] | None = None,
    title: str | None = None,
    tooltip: bool | Sequence[TooltipPart] | None = None,
    legend_position: LegendPosition | None = None,
    key: str | None = None,
    wheel: Wheel | None = None,
    animation: Animation | None = None,
    on_click: ClickHandler | None = None,
    on_legend_click: LegendClickHandler | None = None,
    on_relayout: RelayoutHandler | None = None,
) -> Plot:
    """
    Draw plots on top of each other, such as a line over a scatter, or series
    in other units against an axis of their own.

    Each plot draws against the axes its ``x_axis`` and ``y_axis`` name, and
    plots naming the same axis share it. Zooming and panning move every axis
    together. Each plot keeps its own table, and is downsampled on its own.

    Examples:
        Trades over quotes::

            layer(
                line(quotes, x="Timestamp", y="Mid"),
                scatter(trades, x="Timestamp", y="Price"),
            )

        Volume against a second y axis on the right::

            layer(
                candlestick(bars, x="Timestamp", open="Open", high="High", low="Low", close="Close"),
                area(bars, x="Timestamp", y="Volume", y_axis="right", y_title="Volume"),
            )

        Three axes, configured by name::

            layer(
                line(prices, x="Timestamp", y="Price"),
                area(prices, x="Timestamp", y="Volume", y_axis="volume"),
                line(rates, x="Timestamp", y="Rate", y_axis="rate"),
                y_axes={
                    "volume": axis(side="right", scale=log_scale()),
                    "rate": axis(side="right", title="Rate %"),
                },
            )

    Args:
        *plots: The plots to draw, bottom first. A layered plot can be layered
            again.
        x_axes: Settings of x axes by name, from :func:`axis`. The first x axis
            is named "x", and the one along the top "x2" when a plot passes
            ``x_axis="top"``.
        y_axes: Settings of y axes by name. The first y axis is named "y", and
            the one on the right "y2" when a plot passes ``y_axis="right"``.
        title: Title of the plot. Defaults to the first plot's title.
        tooltip: What to draw while hovering, as each plot takes. Defaults to
            the first plot's.
        legend_position: Where to draw the legend. Defaults to the first
            plot's.
        key: The element's key.
        wheel: What the mouse wheel does: "zoom" about the cursor, or "pan",
            which scrolls the plot and zooms with ctrl or cmd held. Defaults
            to the first plot's, and then to "zoom".
        animation: Whether the plots move to their new places when their
            tables change: True, False, or a duration in milliseconds.
            Defaults to the first plot's, and then to False.
        on_click: Called when the plot area is clicked, not dragged, with a
            dict: ``x`` and ``y``, where it was on the first axes, and
            ``points``, what the tooltip shows there. Each point is a dict of
            its ``series``, ``layer`` (its index in a :func:`layer`),
            ``type``, ``x``, and ``y``; ``open``, ``high``, ``low``, and
            ``close`` for bars; ``x_end`` and ``category`` for gantt bars;
            and ``name`` and ``value`` for map regions. Instants are Java
            Instants.
        on_legend_click: Called when a legend entry is clicked, with a dict
            of its ``series``, ``layer``, and whether it was ``hidden``.
            Clicking an entry hides or shows its series, and double clicking
            shows it alone, or every series again. Return False to keep the
            series as they are.
        on_relayout: Called once a zoom, pan, or reset settles, with the
            range each axis shows, as ``[min, max]`` by axis name: "x" and
            "y", and any others, such as "y2". Not called as the plot follows
            a ticking table.

            Each handler defaults to the first plot's.

    Returns:
        The layered plot.
    """
    if not plots:
        raise ValueError("layer needs at least one plot")
    for plot in plots:
        if not isinstance(plot, Plot):
            raise ValueError(
                f"layer takes 2D plots, such as line() or a layer(), got {plot!r}"
            )

    def first(attribute: str, override: Any) -> Any:
        if override is not None:
            return override
        return next(
            (
                getattr(plot, attribute)
                for plot in plots
                if getattr(plot, attribute) is not None
            ),
            None,
        )

    merged_x: dict[str, Axis] = {}
    merged_y: dict[str, Axis] = {}
    for plot in plots:
        for axis_id, settings in plot.x_axes.items():
            merged_x.setdefault(axis_id, settings)
        for axis_id, settings in plot.y_axes.items():
            merged_y.setdefault(axis_id, settings)
    return Plot(
        [each for plot in plots for each in plot.layers],
        x_axes={**merged_x, **(x_axes or {})},
        y_axes={**merged_y, **(y_axes or {})},
        title=first("title", title),
        tooltip=first("tooltip", tooltip),
        legend_position=first("legend_position", legend_position),
        key=key,
        wheel=first("wheel", wheel),
        animation=first("animation", animation),
        on_click=first("on_click", on_click),
        on_legend_click=first("on_legend_click", on_legend_click),
        on_relayout=first("on_relayout", on_relayout),
    )


def _numbered(
    table: Table,
    column: str,
    name: str,
    start: int,
    step: int,
    label: str | None = None,
) -> Table:
    """
    The distinct values of a column, in the order they first appear, each
    numbered ``start``, ``start + step``, and so on, with the first value of
    ``label`` for each if given. Numbered with ``update_by`` rather than the
    row position, which a ticking table cannot use, so a value added later is
    numbered after the rest.
    """
    distinct = (
        table.select_distinct(column)
        if label is None or label == column
        else table.agg_by([agg.first(label)], by=[column])
    )
    columns = [column] if label is None or label == column else [column, label]
    return (
        distinct.update_view("__GigaplotOne = 1L")
        .update_by(uby.cum_sum(f"{name} = __GigaplotOne"))
        .update_view(f"{name} = {start - step}L + {name} * {step}L")
        .view(columns + [name])
    )


def _gantt_rows(table: Table, y: str, label: str | None = None) -> Table:
    """
    Each category of a gantt plot with its row: 0 for the first to appear,
    then -1, -2, and so on, so the first is at the top and later ones are
    added below. With ``label``, each also has the label of its first bar.
    """
    return _numbered(table, y, _GANTT_ROW, 0, -1, label)


def _gantt_groups(table: Table, by: str) -> Table:
    """Each value of a gantt plot's ``by`` column with its series, from 0."""
    return _numbered(table, by, _GANTT_GROUP, 0, 1)


def _geojson_table(text: str) -> Table:
    """
    A one row table of GeoJSON, which the client fetches once, so rendering
    the plot again, as zooming a layer over it does, does not send it again.
    """
    return new_table([string_col(_GEOJSON_COLUMN, [text])])


def _use_layer(
    layer: _Layer, x_axis: str, y_axis: str, scales: dict[str, Scale]
) -> dict[str, Any]:
    """
    The props of one layer, with the table downsampled for the viewport its
    axes show. Called once per layer, in order, so its hooks keep their place.
    """
    table, x, type, y, ohlc = (
        layer.table,
        layer.x,
        layer.type,
        layer.y,
        layer.ohlc,
    )
    downsample, stacked, groupnorm = layer.downsample, layer.stacked, layer.groupnorm
    x_end, by = layer.x_end, layer.by
    is_gantt = type == "gantt"
    is_choropleth = type == "choropleth"
    category = y[0] if is_gantt and y else None
    # Called on every render, like every hook, even though only choropleths need it
    geojson_table = ui.use_memo(
        lambda: (
            _geojson_table(layer.geojson_text)
            if layer.geojson_text is not None
            else None
        ),
        [layer.geojson_text],
    )
    x_scale, y_scale = scales.get("x_scale"), scales.get("y_scale")
    # Gantt rows and series are numbered on the server, so it can bin by them.
    # Called on every render, like every hook, even though only gantt needs it.
    rows_table = ui.use_memo(
        lambda: (
            _gantt_rows(table, category, layer.y_label)
            if category is not None
            else None
        ),
        [table, category, layer.y_label],
    )
    groups_table = ui.use_memo(
        lambda: _gantt_groups(table, by) if is_gantt and by is not None else None,
        [table, is_gantt, by],
    )
    table = ui.use_memo(
        lambda: (
            table
            if rows_table is None
            else (
                table.natural_join(rows_table, on=[category], joins=[_GANTT_ROW])
                if groups_table is None
                else table.natural_join(
                    rows_table, on=[category], joins=[_GANTT_ROW]
                ).natural_join(groups_table, on=[by], joins=[_GANTT_GROUP])
            )
        ),
        [table, rows_table, groups_table],
    )
    # Called on every render, like every hook, even though only bars need it
    table, ohlc = ui.use_memo(
        lambda: (table, ohlc) if ohlc is None else _unique_ohlc(table, x, ohlc),
        [table, x, ohlc],
    )
    table = ui.use_memo(
        lambda: _stack_areas(table, y, groupnorm) if stacked and y else table,
        [table, y, stacked, groupnorm],
    )
    # What a downsampler is given: the y columns, each bar's four columns in
    # turn, or a gantt bar's end, row, and series
    if is_gantt:
        value_columns = [x_end, _GANTT_ROW] + ([_GANTT_GROUP] if by else [])
    elif ohlc is None:
        value_columns = list(y)
    else:
        value_columns = [column for series in zip(*ohlc) for column in series]
    columns_key = (y, ohlc, x_end, by)
    downsampler: Downsampler | None = None
    if callable(downsample):
        downsampler = downsample
    elif downsample:
        downsampler = lambda t, x_col, cols, viewport: downsample_table(
            t, x_col, cols, viewport, type
        )
    is_downsampled = downsampler is not None

    viewport, set_viewport = ui.use_state(None)

    # The client asks for a viewport once it knows the bounds and its size
    def make_bounds() -> Table | None:
        if not is_downsampled:
            return None
        if type == "area":
            return area_bounds(table, x, value_columns)
        if is_gantt:
            return gantt_bounds(table, x, x_end, _GANTT_ROW)
        if ohlc is None:
            return bounds(table, x, value_columns)
        _opens, highs, lows, _closes = ohlc
        return ohlc_bounds(table, x, lows, highs)

    plot_bounds = ui.use_memo(make_bounds, [table, x, columns_key, is_downsampled])

    plot_table = ui.use_memo(
        lambda: (
            table
            if downsampler is None
            else (
                None
                if viewport is None
                else downsampler(table, x, value_columns, {**viewport, **scales})
            )
        ),
        # The default downsampler is recreated each render, so depend on what it uses
        [table, x, columns_key, type, downsample, viewport, x_scale, y_scale],
    )

    on_viewport_change = ui.use_callback(
        lambda params: set_viewport(_parse_viewport(params)), [set_viewport]
    )

    opens, highs, lows, closes = ohlc if ohlc is not None else (None,) * 4
    choropleth_props = (
        {
            "locations": x,
            "geojson": geojson_table,
            "geojsonUrl": layer.geojson_url,
            "featureIdKey": layer.feature_id_key,
            "nameKey": layer.name_key,
            "unwrapLongitude": layer.unwrap_longitude,
            "colorScale": (
                list(layer.color_scale) if layer.color_scale is not None else None
            ),
            "rangeColor": (
                list(layer.range_color) if layer.range_color is not None else None
            ),
            "color": [layer.border_color] if layer.border_color is not None else None,
            "size": layer.border_width,
        }
        if is_choropleth
        else {}
    )
    # Nested props are not renamed, so these keys are already as the client reads them
    return {
        **choropleth_props,
        "table": plot_table,
        # Lets the client tell when the table matches the viewport it last asked for
        "viewport": viewport if is_downsampled else None,
        "bounds": plot_bounds,
        "onViewportChange": on_viewport_change if is_downsampled else None,
        "x": x,
        # A gantt plot's rows are numbered in a column of their own
        "y": [_GANTT_ROW] if is_gantt else list(y) if y is not None else None,
        "xEnd": x_end,
        # The column the client labels rows with
        "category": layer.y_label if layer.y_label is not None else category,
        "rows": rows_table,
        "barLabels": layer.bar_labels if is_gantt else None,
        "barHeight": layer.bar_height,
        "barHeights": dict(layer.bar_heights) if layer.bar_heights else None,
        "colorMap": dict(layer.color_map) if layer.color_map else None,
        "visibleRows": layer.visible_rows,
        "visibleSpan": layer.visible_span,
        "by": by if is_gantt else None,
        "groups": groups_table,
        "open": list(opens) if opens is not None else None,
        "high": list(highs) if highs is not None else None,
        "low": list(lows) if lows is not None else None,
        "close": list(closes) if closes is not None else None,
        "type": type,
        "stacked": stacked,
        "fill": list(layer.fill) if layer.fill is not None else None,
        "xAxis": x_axis,
        "yAxis": y_axis,
        "xScale": x_scale.spec() if x_scale is not None else None,
        "yScale": y_scale.spec() if y_scale is not None else None,
    }


@ui.component
def _layered(plot: _ResolvedPlot) -> ui.BaseElement:
    """The element every 2D plot renders: its layers, and the axes they are on."""
    axes = dict(plot.axes)
    layers = []
    for each, x_axis, y_axis in plot.layers:
        scales: dict[str, Scale] = {}
        if axes[x_axis].scale is not None:
            scales["x_scale"] = axes[x_axis].scale
        if axes[y_axis].scale is not None:
            scales["y_scale"] = axes[y_axis].scale
        layers.append(_use_layer(each, x_axis, y_axis, scales))
    # The name must match the key in the mapping in GigaplotPlugin.ts
    return ui.BaseElement(
        "deephaven_plugin_gigaplot.gigaplot",
        title=plot.title,
        tooltip=plot.tooltip,
        legend_position=plot.legend_position,
        wheel=plot.wheel,
        animation=plot.animation,
        on_click=_client_handler(plot.events.on_click, _from_client_click),
        on_legend_click=_client_handler(
            plot.events.on_legend_click, _from_client_event
        ),
        on_relayout=_client_handler(plot.events.on_relayout, _from_client_relayout),
        # The client defaults titles that are None to the first layer's column
        axes={
            axis_id: {"side": resolved.side, "title": resolved.title}
            for axis_id, resolved in plot.axes
        },
        layers=layers,
    )


def _single(
    layer: _Layer,
    title: str | None,
    tooltip: bool | Sequence[TooltipPart] | None,
    legend_position: LegendPosition | None,
    wheel: Wheel | None = None,
    animation: Animation | None = None,
    events: _Events = _Events(),
) -> Plot:
    return Plot(
        [layer],
        title=title,
        tooltip=tooltip,
        legend_position=legend_position,
        wheel=wheel,
        animation=animation,
        on_click=events.on_click,
        on_legend_click=events.on_legend_click,
        on_relayout=events.on_relayout,
    )


def line(
    table: Table,
    x: str,
    y: str | Sequence[str],
    title: str | None = None,
    x_title: str | None = None,
    y_title: str | None = None,
    downsample: bool | Downsampler = True,
    tooltip: bool | Sequence[TooltipPart] | None = None,
    legend_position: LegendPosition | None = None,
    x_scale: ScaleLike = None,
    y_scale: ScaleLike = None,
    x_axis: AxisRef | None = None,
    y_axis: AxisRef | None = None,
    animation: Animation | None = None,
    on_click: ClickHandler | None = None,
    on_legend_click: LegendClickHandler | None = None,
    on_relayout: RelayoutHandler | None = None,
) -> Plot:
    """
    Plot columns of a table as lines. The table should be sorted by x. Hovering
    snaps to the x under the cursor, showing every line's value there.

    Args:
        table: The table to plot. Ticking tables update the plot live.
        x: The column to use for x values.
        y: The column, or columns, to plot against x. Each one is a line.
        title: Optional title for the plot.
        x_title: Title for the x axis. Defaults to the x column name. Pass an
            empty string to hide it.
        y_title: Title for the y axis. Defaults to the y column name when
            there is one; several y columns have no default, since the legend
            names them. Pass an empty string to hide it.
        downsample: Reduce the table on the server to what the plot can show
            at its current size, zoom, and pan, and replace the reduced table as
            those change. Pass a Downsampler to use your own algorithm, or False
            to send the whole table to the client.
        tooltip: What to draw while hovering the plot. True draws a tooltip box
            and markers on the hovered points, and False draws nothing. To
            choose, pass the parts to draw: "box" for the tooltip box,
            "markers", "guides" for dashed lines from the points to the axes,
            "x_axis_label" to label the hovered x on the x axis, and
            "y_axis_labels" to label each hovered value on the y axis in its
            series' color.
        legend_position: Where to draw the legend. "overlay" lists the series
            across the top of the plot, over the data; "right" lists them in a
            column beside the plot, which narrows to make room. Defaults to
            "overlay".
        x_scale: How x values map to positions along the axis: a scale from
            :func:`calendar_scale` to remove the nights, weekends, and holidays
            between business sessions, or :func:`breaks_scale`,
            :func:`log_scale`, :func:`exp_scale`, or :func:`pow_scale`, or
            "log". Defaults to linear. The table is downsampled into bins even
            along the scale.
        y_scale: How y values map to positions: :func:`log_scale`,
            :func:`exp_scale`, :func:`pow_scale`, or "log". Defaults to linear.
        x_axis: The x axis to draw against, for layering this plot with
            others with :func:`layer`: "bottom", the default, "top" for a
            second x axis along the top, a name of your own, or an
            :func:`axis`.
        y_axis: The y axis to draw against: "left", the default, "right" for
            a second y axis on the right, a name of your own, or an
            :func:`axis`.
        animation: Move points to their new positions when the table
            changes, rather than jump: True for the default of 300
            milliseconds, or how long they take, in milliseconds. Zooming,
            panning, and resizing never animate. Defaults to False.
        on_click: Called when the plot area is clicked, not dragged, with a
            dict: ``x`` and ``y``, where it was on the first axes, and
            ``points``, what the tooltip shows there. Each point is a dict of
            its ``series``, ``layer`` (its index in a :func:`layer`),
            ``type``, ``x``, and ``y``; ``open``, ``high``, ``low``, and
            ``close`` for bars; ``x_end`` and ``category`` for gantt bars;
            and ``name`` and ``value`` for map regions. Instants are Java
            Instants.
        on_legend_click: Called when a legend entry is clicked, with a dict
            of its ``series``, ``layer``, and whether it was ``hidden``.
            Clicking an entry hides or shows its series, and double clicking
            shows it alone, or every series again. Return False to keep the
            series as they are.
        on_relayout: Called once a zoom, pan, or reset settles, with the
            range each axis shows, as ``[min, max]`` by axis name: "x" and
            "y", and any others, such as "y2". Not called as the plot follows
            a ticking table.
    Returns:
        The plot, to render, or to draw with others with :func:`layer`.
    """
    return _single(
        _Layer(
            table,
            x,
            "line",
            tuple(_as_list(y)),
            None,
            x_axis,
            y_axis,
            x_title,
            y_title,
            x_scale,
            y_scale,
            downsample,
        ),
        title,
        tooltip,
        legend_position,
        animation=animation,
        events=_Events(on_click, on_legend_click, on_relayout),
    )


def scatter(
    table: Table,
    x: str,
    y: str | Sequence[str],
    title: str | None = None,
    x_title: str | None = None,
    y_title: str | None = None,
    downsample: bool | Downsampler = True,
    tooltip: bool | Sequence[TooltipPart] | None = None,
    legend_position: LegendPosition | None = None,
    x_scale: ScaleLike = None,
    y_scale: ScaleLike = None,
    x_axis: AxisRef | None = None,
    y_axis: AxisRef | None = None,
    animation: Animation | None = None,
    on_click: ClickHandler | None = None,
    on_legend_click: LegendClickHandler | None = None,
    on_relayout: RelayoutHandler | None = None,
) -> Plot:
    """
    Plot columns of a table as points. Hovering needs the cursor over a point.

    Args:
        table: The table to plot. Ticking tables update the plot live.
        x: The column to use for x values.
        y: The column, or columns, to plot against x. Each one is a series.
        title: Optional title for the plot.
        x_title: Title for the x axis. Defaults to the x column name. Pass an
            empty string to hide it.
        y_title: Title for the y axis. Defaults to the y column name when
            there is one; several y columns have no default, since the legend
            names them. Pass an empty string to hide it.
        downsample: Reduce the table on the server to what the plot can show
            at its current size, zoom, and pan, and replace the reduced table as
            those change. Pass a Downsampler to use your own algorithm, or False
            to send the whole table to the client.
        tooltip: What to draw while hovering the plot. True draws a tooltip box
            and markers on the hovered points, and False draws nothing. To
            choose, pass the parts to draw: "box" for the tooltip box,
            "markers", "guides" for dashed lines from the points to the axes,
            "x_axis_label" to label the hovered x on the x axis, and
            "y_axis_labels" to label each hovered value on the y axis in its
            series' color.
        legend_position: Where to draw the legend. "overlay" lists the series
            across the top of the plot, over the data; "right" lists them in a
            column beside the plot, which narrows to make room. Defaults to
            "overlay".
        x_scale: How x values map to positions along the axis: a scale from
            :func:`calendar_scale` to remove the nights, weekends, and holidays
            between business sessions, or :func:`breaks_scale`,
            :func:`log_scale`, :func:`exp_scale`, or :func:`pow_scale`, or
            "log". Defaults to linear. The table is downsampled into bins even
            along the scale.
        y_scale: How y values map to positions: :func:`log_scale`,
            :func:`exp_scale`, :func:`pow_scale`, or "log". Defaults to linear.
        x_axis: The x axis to draw against, for layering this plot with
            others with :func:`layer`: "bottom", the default, "top" for a
            second x axis along the top, a name of your own, or an
            :func:`axis`.
        y_axis: The y axis to draw against: "left", the default, "right" for
            a second y axis on the right, a name of your own, or an
            :func:`axis`.
        animation: Move points to their new positions when the table
            changes, rather than jump: True for the default of 300
            milliseconds, or how long they take, in milliseconds. Zooming,
            panning, and resizing never animate. Defaults to False.
        on_click: Called when the plot area is clicked, not dragged, with a
            dict: ``x`` and ``y``, where it was on the first axes, and
            ``points``, what the tooltip shows there. Each point is a dict of
            its ``series``, ``layer`` (its index in a :func:`layer`),
            ``type``, ``x``, and ``y``; ``open``, ``high``, ``low``, and
            ``close`` for bars; ``x_end`` and ``category`` for gantt bars;
            and ``name`` and ``value`` for map regions. Instants are Java
            Instants.
        on_legend_click: Called when a legend entry is clicked, with a dict
            of its ``series``, ``layer``, and whether it was ``hidden``.
            Clicking an entry hides or shows its series, and double clicking
            shows it alone, or every series again. Return False to keep the
            series as they are.
        on_relayout: Called once a zoom, pan, or reset settles, with the
            range each axis shows, as ``[min, max]`` by axis name: "x" and
            "y", and any others, such as "y2". Not called as the plot follows
            a ticking table.
    Returns:
        The plot, to render, or to draw with others with :func:`layer`.
    """
    return _single(
        _Layer(
            table,
            x,
            "scatter",
            tuple(_as_list(y)),
            None,
            x_axis,
            y_axis,
            x_title,
            y_title,
            x_scale,
            y_scale,
            downsample,
        ),
        title,
        tooltip,
        legend_position,
        animation=animation,
        events=_Events(on_click, on_legend_click, on_relayout),
    )


def area(
    table: Table,
    x: str,
    y: str | Sequence[str],
    title: str | None = None,
    x_title: str | None = None,
    y_title: str | None = None,
    downsample: bool | Downsampler = True,
    tooltip: bool | Sequence[TooltipPart] | None = None,
    legend_position: LegendPosition | None = None,
    x_scale: ScaleLike = None,
    y_scale: ScaleLike = None,
    stacked: bool = True,
    groupnorm: GroupNorm | None = None,
    fill: Fill | Sequence[Fill | None] | None = None,
    x_axis: AxisRef | None = None,
    y_axis: AxisRef | None = None,
    animation: Animation | None = None,
    on_click: ClickHandler | None = None,
    on_legend_click: LegendClickHandler | None = None,
    on_relayout: RelayoutHandler | None = None,
) -> Plot:
    """
    Plot columns of a table as filled areas. Like ``deephaven.plot.express``,
    several y columns are stacked, each on top of the one before it, so the top
    shows their total. Areas are filled down to zero, which is always in view.
    The table should be sorted by x. Hovering snaps to the x under the cursor,
    showing each column's own value there.

    Args:
        table: The table to plot. Ticking tables update the plot live.
        x: The column to use for x values.
        y: The column, or columns, to plot against x. Each one is an area.
        title: Optional title for the plot.
        x_title: Title for the x axis. Defaults to the x column name. Pass an
            empty string to hide it.
        y_title: Title for the y axis. Defaults to the y column name when
            there is one; several y columns have no default, since the legend
            names them. Pass an empty string to hide it.
        downsample: Reduce the table on the server to what the plot can show
            at its current size, zoom, and pan, and replace the reduced table as
            those change. Stacked columns are summed first, so a Downsampler of
            your own receives the running totals. Pass False to send the whole
            table to the client.
        tooltip: What to draw while hovering the plot. True draws a tooltip box
            and markers on the hovered points, and False draws nothing. To
            choose, pass the parts to draw: "box" for the tooltip box,
            "markers", "guides" for dashed lines from the points to the axes,
            "x_axis_label" to label the hovered x on the x axis, and
            "y_axis_labels" to label each hovered value on the y axis in its
            series' color.
        legend_position: Where to draw the legend. "overlay" lists the series
            across the top of the plot, over the data; "right" lists them in a
            column beside the plot, which narrows to make room. Defaults to
            "overlay".
        x_scale: How x values map to positions along the axis: a scale from
            :func:`calendar_scale` to remove the nights, weekends, and holidays
            between business sessions, or :func:`breaks_scale`,
            :func:`log_scale`, :func:`exp_scale`, or :func:`pow_scale`, or
            "log". Defaults to linear. The table is downsampled into bins even
            along the scale.
        y_scale: How y values map to positions: :func:`log_scale`,
            :func:`exp_scale`, :func:`pow_scale`, or "log". Defaults to linear.
        stacked: Stack the areas, each on top of the one before it. Missing
            values count as zero. False fills every area down to zero, overlapping
            each other.
        groupnorm: Normalize stacked areas at each x by their total: "fraction"
            to fill from 0 to 1, or "percent" from 0 to 100. Needs ``stacked``.
        fill: How to fill the areas: a CSS color, or a gradient from
            :func:`linear_gradient`, for every area, or a sequence with one per
            y column, where None keeps the default. By default an area is its
            line color, half transparent.
        x_axis: The x axis to draw against, for layering this plot with
            others with :func:`layer`: "bottom", the default, "top" for a
            second x axis along the top, a name of your own, or an
            :func:`axis`.
        y_axis: The y axis to draw against: "left", the default, "right" for
            a second y axis on the right, a name of your own, or an
            :func:`axis`.
        animation: Move areas to their new heights when the table changes,
            rather than jump: True for the default of 300 milliseconds, or how
            long it takes, in milliseconds. Defaults to False.
        on_click: Called when the plot area is clicked, not dragged, with a
            dict: ``x`` and ``y``, where it was on the first axes, and
            ``points``, what the tooltip shows there. Each point is a dict of
            its ``series``, ``layer`` (its index in a :func:`layer`),
            ``type``, ``x``, and ``y``; ``open``, ``high``, ``low``, and
            ``close`` for bars; ``x_end`` and ``category`` for gantt bars;
            and ``name`` and ``value`` for map regions. Instants are Java
            Instants.
        on_legend_click: Called when a legend entry is clicked, with a dict
            of its ``series``, ``layer``, and whether it was ``hidden``.
            Clicking an entry hides or shows its series, and double clicking
            shows it alone, or every series again. Return False to keep the
            series as they are.
        on_relayout: Called once a zoom, pan, or reset settles, with the
            range each axis shows, as ``[min, max]`` by axis name: "x" and
            "y", and any others, such as "y2". Not called as the plot follows
            a ticking table.
    Returns:
        The plot, to render, or to draw with others with :func:`layer`.
    """
    ys = tuple(_as_list(y))
    if groupnorm is not None and groupnorm not in _GROUPNORMS:
        raise ValueError(
            f"groupnorm must be one of {list(_GROUPNORMS)} or None, got {groupnorm!r}"
        )
    if groupnorm is not None and not stacked:
        raise ValueError("groupnorm normalizes stacked areas, so it needs stacked=True")
    if stacked and len(set(ys)) != len(ys):
        raise ValueError("Each stacked y column must be different")
    return _single(
        _Layer(
            table,
            x,
            "area",
            ys,
            None,
            x_axis,
            y_axis,
            x_title,
            y_title,
            x_scale,
            y_scale,
            downsample,
            stacked=stacked,
            groupnorm=groupnorm,
            fill=_parse_fills(fill, len(ys)),
        ),
        title,
        tooltip,
        legend_position,
        animation=animation,
        events=_Events(on_click, on_legend_click, on_relayout),
    )


def _bars(
    type: SeriesType,
    table: Table,
    x: str,
    open: str | Sequence[str],
    high: str | Sequence[str],
    low: str | Sequence[str],
    close: str | Sequence[str],
    title: str | None,
    x_title: str | None,
    y_title: str | None,
    downsample: bool | Downsampler,
    tooltip: bool | Sequence[TooltipPart] | None,
    legend_position: LegendPosition | None,
    x_scale: ScaleLike,
    y_scale: ScaleLike,
    x_axis: AxisRef | None,
    y_axis: AxisRef | None,
    animation: Animation | None = None,
    events: _Events = _Events(),
) -> Plot:
    ohlc = tuple(tuple(columns) for columns in _ohlc_columns(open, high, low, close))
    return _single(
        _Layer(
            table,
            x,
            type,
            None,
            ohlc,
            x_axis,
            y_axis,
            x_title,
            y_title,
            x_scale,
            y_scale,
            downsample,
        ),
        title,
        tooltip,
        legend_position,
        animation=animation,
        events=events,
    )


def ohlc(
    table: Table,
    x: str,
    open: str | Sequence[str],
    high: str | Sequence[str],
    low: str | Sequence[str],
    close: str | Sequence[str],
    title: str | None = None,
    x_title: str | None = None,
    y_title: str | None = None,
    downsample: bool | Downsampler = True,
    tooltip: bool | Sequence[TooltipPart] | None = None,
    legend_position: LegendPosition | None = None,
    x_scale: ScaleLike = None,
    y_scale: ScaleLike = None,
    x_axis: AxisRef | None = None,
    y_axis: AxisRef | None = None,
    animation: Animation | None = None,
    on_click: ClickHandler | None = None,
    on_legend_click: LegendClickHandler | None = None,
    on_relayout: RelayoutHandler | None = None,
) -> Plot:
    """
    Plot open, high, low, and close values as OHLC bars: a line from low to
    high, with a tick to the left at the open and to the right at the close.
    Bars that close below their open are drawn in the decreasing color. When
    there are more bars than fit, neighbouring bars are combined into longer
    periods, and zooming in shows the originals. Hovering snaps to the bar
    under the cursor and lists its values.

    Args:
        table: The table to plot, sorted by x. Ticking tables update the plot
            live.
        x: The column to use for x values, such as the start of each period.
        open: The column of opening values, or one per series.
        high: The column of high values, or one per series.
        low: The column of low values, or one per series.
        close: The column of closing values, or one per series. A series is
            named after its close column.
        title: Optional title for the plot.
        x_title: Title for the x axis. Defaults to the x column name. Pass an
            empty string to hide it.
        y_title: Title for the y axis. None by default. Pass a string to show
            one.
        downsample: Reduce the table on the server to what the plot can show
            at its current size, zoom, and pan, and replace the reduced table as
            those change. Pass a Downsampler to use your own algorithm, or False
            to send the whole table to the client.
        tooltip: What to draw while hovering the plot. True draws a tooltip box
            and markers on the hovered points, and False draws nothing. To
            choose, pass the parts to draw: "box" for the tooltip box,
            "markers", "guides" for dashed lines from the points to the axes,
            "x_axis_label" to label the hovered x on the x axis, and
            "y_axis_labels" to label each hovered value on the y axis in its
            series' color.
        legend_position: Where to draw the legend. "overlay" lists the series
            across the top of the plot, over the data; "right" lists them in a
            column beside the plot, which narrows to make room. Defaults to
            "overlay".
        x_scale: How x values map to positions along the axis: a scale from
            :func:`calendar_scale` to remove the nights, weekends, and holidays
            between business sessions, or :func:`breaks_scale`,
            :func:`log_scale`, :func:`exp_scale`, or :func:`pow_scale`, or
            "log". Defaults to linear. The table is downsampled into bins even
            along the scale.
        y_scale: How y values map to positions: :func:`log_scale`,
            :func:`exp_scale`, :func:`pow_scale`, or "log". Defaults to linear.
        x_axis: The x axis to draw against, for layering this plot with
            others with :func:`layer`: "bottom", the default, "top" for a
            second x axis along the top, a name of your own, or an
            :func:`axis`.
        y_axis: The y axis to draw against: "left", the default, "right" for
            a second y axis on the right, a name of your own, or an
            :func:`axis`.
        animation: Move bars to their new prices when the table changes, rather
            than jump: True for the default of 300 milliseconds, or how long it
            takes, in milliseconds. Defaults to False.
        on_click: Called when the plot area is clicked, not dragged, with a
            dict: ``x`` and ``y``, where it was on the first axes, and
            ``points``, what the tooltip shows there. Each point is a dict of
            its ``series``, ``layer`` (its index in a :func:`layer`),
            ``type``, ``x``, and ``y``; ``open``, ``high``, ``low``, and
            ``close`` for bars; ``x_end`` and ``category`` for gantt bars;
            and ``name`` and ``value`` for map regions. Instants are Java
            Instants.
        on_legend_click: Called when a legend entry is clicked, with a dict
            of its ``series``, ``layer``, and whether it was ``hidden``.
            Clicking an entry hides or shows its series, and double clicking
            shows it alone, or every series again. Return False to keep the
            series as they are.
        on_relayout: Called once a zoom, pan, or reset settles, with the
            range each axis shows, as ``[min, max]`` by axis name: "x" and
            "y", and any others, such as "y2". Not called as the plot follows
            a ticking table.
    Returns:
        The plot, to render, or to draw with others with :func:`layer`.
    """
    return _bars(
        "ohlc",
        table,
        x,
        open,
        high,
        low,
        close,
        title,
        x_title,
        y_title,
        downsample,
        tooltip,
        legend_position,
        x_scale,
        y_scale,
        x_axis,
        y_axis,
        animation,
        _Events(on_click, on_legend_click, on_relayout),
    )


def candlestick(
    table: Table,
    x: str,
    open: str | Sequence[str],
    high: str | Sequence[str],
    low: str | Sequence[str],
    close: str | Sequence[str],
    title: str | None = None,
    x_title: str | None = None,
    y_title: str | None = None,
    downsample: bool | Downsampler = True,
    tooltip: bool | Sequence[TooltipPart] | None = None,
    legend_position: LegendPosition | None = None,
    x_scale: ScaleLike = None,
    y_scale: ScaleLike = None,
    x_axis: AxisRef | None = None,
    y_axis: AxisRef | None = None,
    animation: Animation | None = None,
    on_click: ClickHandler | None = None,
    on_legend_click: LegendClickHandler | None = None,
    on_relayout: RelayoutHandler | None = None,
) -> Plot:
    """
    Plot open, high, low, and close values as candlesticks: a line from low to
    high, with a body from the open to the close. Bars that close below their
    open are drawn in the decreasing color. When there are more bars than fit,
    neighbouring bars are combined into longer periods, and zooming in shows
    the originals. Hovering snaps to the bar under the cursor and lists its
    values.

    Args:
        table: The table to plot, sorted by x. Ticking tables update the plot
            live.
        x: The column to use for x values, such as the start of each period.
        open: The column of opening values, or one per series.
        high: The column of high values, or one per series.
        low: The column of low values, or one per series.
        close: The column of closing values, or one per series. A series is
            named after its close column.
        title: Optional title for the plot.
        x_title: Title for the x axis. Defaults to the x column name. Pass an
            empty string to hide it.
        y_title: Title for the y axis. None by default. Pass a string to show
            one.
        downsample: Reduce the table on the server to what the plot can show
            at its current size, zoom, and pan, and replace the reduced table as
            those change. Pass a Downsampler to use your own algorithm, or False
            to send the whole table to the client.
        tooltip: What to draw while hovering the plot. True draws a tooltip box
            and markers on the hovered points, and False draws nothing. To
            choose, pass the parts to draw: "box" for the tooltip box,
            "markers", "guides" for dashed lines from the points to the axes,
            "x_axis_label" to label the hovered x on the x axis, and
            "y_axis_labels" to label each hovered value on the y axis in its
            series' color.
        legend_position: Where to draw the legend. "overlay" lists the series
            across the top of the plot, over the data; "right" lists them in a
            column beside the plot, which narrows to make room. Defaults to
            "overlay".
        x_scale: How x values map to positions along the axis: a scale from
            :func:`calendar_scale` to remove the nights, weekends, and holidays
            between business sessions, or :func:`breaks_scale`,
            :func:`log_scale`, :func:`exp_scale`, or :func:`pow_scale`, or
            "log". Defaults to linear. The table is downsampled into bins even
            along the scale.
        y_scale: How y values map to positions: :func:`log_scale`,
            :func:`exp_scale`, :func:`pow_scale`, or "log". Defaults to linear.
        x_axis: The x axis to draw against, for layering this plot with
            others with :func:`layer`: "bottom", the default, "top" for a
            second x axis along the top, a name of your own, or an
            :func:`axis`.
        y_axis: The y axis to draw against: "left", the default, "right" for
            a second y axis on the right, a name of your own, or an
            :func:`axis`.
        animation: Move candles to their new prices when the table changes,
            rather than jump: True for the default of 300 milliseconds, or how
            long it takes, in milliseconds. Defaults to False.
        on_click: Called when the plot area is clicked, not dragged, with a
            dict: ``x`` and ``y``, where it was on the first axes, and
            ``points``, what the tooltip shows there. Each point is a dict of
            its ``series``, ``layer`` (its index in a :func:`layer`),
            ``type``, ``x``, and ``y``; ``open``, ``high``, ``low``, and
            ``close`` for bars; ``x_end`` and ``category`` for gantt bars;
            and ``name`` and ``value`` for map regions. Instants are Java
            Instants.
        on_legend_click: Called when a legend entry is clicked, with a dict
            of its ``series``, ``layer``, and whether it was ``hidden``.
            Clicking an entry hides or shows its series, and double clicking
            shows it alone, or every series again. Return False to keep the
            series as they are.
        on_relayout: Called once a zoom, pan, or reset settles, with the
            range each axis shows, as ``[min, max]`` by axis name: "x" and
            "y", and any others, such as "y2". Not called as the plot follows
            a ticking table.
    Returns:
        The plot, to render, or to draw with others with :func:`layer`.
    """
    return _bars(
        "candlestick",
        table,
        x,
        open,
        high,
        low,
        close,
        title,
        x_title,
        y_title,
        downsample,
        tooltip,
        legend_position,
        x_scale,
        y_scale,
        x_axis,
        y_axis,
        animation,
        _Events(on_click, on_legend_click, on_relayout),
    )


def gantt(
    table: Table,
    x_start: str,
    x_end: str,
    y: str,
    by: str | None = None,
    title: str | None = None,
    x_title: str | None = None,
    y_title: str | None = None,
    downsample: bool | Downsampler = True,
    tooltip: bool | Sequence[TooltipPart] | None = None,
    legend_position: LegendPosition | None = None,
    x_scale: ScaleLike = None,
    x_axis: AxisRef | None = None,
    y_axis: AxisRef | None = None,
    y_label: str | None = None,
    bar_labels: bool = False,
    bar_height: float | Mapping[str, float] | None = None,
    color_discrete_map: Mapping[str, str] | None = None,
    visible_rows: int | None = None,
    visible_span: Any = None,
    wheel: Wheel | None = None,
    animation: Animation | None = None,
    on_click: ClickHandler | None = None,
    on_legend_click: LegendClickHandler | None = None,
    on_relayout: RelayoutHandler | None = None,
) -> Plot:
    """
    Plot each row of a table as a bar from its start to its end, in a row
    for its category, such as the tasks of a schedule or the jobs of a
    cluster's machines. Categories are rows from the top down, in the order
    they first appear, and new ones are added at the bottom. Hovering a bar
    lists its category, start, and end.

    Downsampling merges the bars each pixel row covers, so a plot of millions
    of bars only sends what fits on screen, and zooming in shows the bars
    themselves.

    Examples:
        A project plan, with a series per phase::

            gantt(tasks, x_start="Start", x_end="End", y="Task", by="Phase")

        A schedule of a million tasks, a row each, labelled with their
        names, that opens on its first rows and weeks and scrolls down::

            gantt(
                tasks, x_start="Start", x_end="End", y="Id", y_label="Task",
                bar_labels=True, visible_rows=30, visible_span="P21D", wheel="pan",
            )

    Args:
        table: The table to plot, a row per bar, in any order. Ticking tables
            update the plot live, such as bars whose end moves as they run.
        x_start: The column of where each bar starts. Numeric or Instant.
        x_end: The column of where each bar ends, of the same type. A null
            end draws a bar as a milestone at its start.
        y: The column of each bar's category, which picks its row. Any type;
            rows are labelled with its values.
        by: A column to split the bars into series by, each drawn in its own
            color and listed in the legend under its value. Series are in the
            order their values first appear. Defaults to one series, named
            after ``y``.
        title: Optional title for the plot.
        x_title: Title for the x axis. Defaults to the x_start column name.
            Pass an empty string to hide it.
        y_title: Title for the y axis. Defaults to the y column name. Pass an
            empty string to hide it.
        downsample: Reduce the table on the server to what the plot can show
            at its current size, zoom, and pan, and replace the reduced table as
            those change. Pass a Downsampler to use your own algorithm, or False
            to send the whole table to the client.
        tooltip: What to draw while hovering the plot. True draws a tooltip box
            and outlines the hovered bar, and False draws nothing. To choose,
            pass the parts to draw: "box" for the tooltip box, "markers" for
            the outline, "guides" for dashed lines from the bar to the axes,
            "x_axis_label" to label its start on the x axis, and
            "y_axis_labels" to label its category on the y axis.
        legend_position: Where to draw the legend. "overlay" lists the series
            across the top of the plot, over the data; "right" lists them in a
            column beside the plot, which narrows to make room. Defaults to
            "overlay".
        x_scale: How x values map to positions along the axis: a scale from
            :func:`calendar_scale` to remove the nights, weekends, and holidays
            between business sessions, or :func:`breaks_scale`,
            :func:`log_scale`, :func:`exp_scale`, or :func:`pow_scale`, or
            "log". Defaults to linear. Bars are binned evenly along the scale.
        x_axis: The x axis to draw against, for layering this plot with
            others with :func:`layer`: "bottom", the default, "top" for a
            second x axis along the top, a name of your own, or an
            :func:`axis`.
        y_axis: The y axis to draw against: "left", the default, "right" for
            a second y axis on the right, a name of your own, or an
            :func:`axis`. Each gantt plot numbers its own rows, so gantt plots
            layered together should draw against axes of their own.
        y_label: A column to label rows with, in place of ``y``, so ``y`` can
            be a unique key, such as a task id, while rows show names that
            repeat. Each row takes the label of its first bar. Defaults the
            y axis title.
        bar_labels: Label each bar with its row's label, beside its end,
            while rows are tall enough for text. Suits a bar per row.
        bar_height: Height of the bars as a fraction of a row, or a dict of
            heights by value of ``by``, such as thin bars for summary rows.
            Defaults to the theme's.
        color_discrete_map: Colors of the series by value of ``by``, as CSS
            colors. Others take the theme's colors in turn.
        visible_rows: Open on this many of the first rows, rather than all of
            them, at a size to read. Scroll with ``wheel="pan"``, and double
            click to see every row.
        visible_span: Open on this much of x from the earliest start, rather
            than all of it: a duration for an Instant column, such as
            ``"P21D"``, ``"PT8H"``, or a ``timedelta``, or a number for a
            numeric one.
        wheel: What the mouse wheel does: "zoom" about the cursor, the
            default, or "pan", which scrolls down the rows and across with
            shift held, and zooms with ctrl or cmd held.
        animation: Move bars to their new starts, ends, and rows when the table
            changes, rather than jump: True for the default of 300
            milliseconds, or how long it takes, in milliseconds. Defaults to
            False.
        on_click: Called when the plot area is clicked, not dragged, with a
            dict: ``x`` and ``y``, where it was on the first axes, and
            ``points``, what the tooltip shows there. Each point is a dict of
            its ``series``, ``layer`` (its index in a :func:`layer`),
            ``type``, ``x``, and ``y``; ``open``, ``high``, ``low``, and
            ``close`` for bars; ``x_end`` and ``category`` for gantt bars;
            and ``name`` and ``value`` for map regions. Instants are Java
            Instants.
        on_legend_click: Called when a legend entry is clicked, with a dict
            of its ``series``, ``layer``, and whether it was ``hidden``.
            Clicking an entry hides or shows its series, and double clicking
            shows it alone, or every series again. Return False to keep the
            series as they are.
        on_relayout: Called once a zoom, pan, or reset settles, with the
            range each axis shows, as ``[min, max]`` by axis name: "x" and
            "y", and any others, such as "y2". Not called as the plot follows
            a ticking table.
    Returns:
        The plot, to render, or to draw with others with :func:`layer`.
    """
    for name, column in (("x_start", x_start), ("x_end", x_end), ("y", y)):
        if not isinstance(column, str) or not column:
            raise ValueError(f"{name} must be a column name, got {column!r}")
    for name, column in (("by", by), ("y_label", y_label)):
        if column is not None and (not isinstance(column, str) or not column):
            raise ValueError(f"{name} must be a column name or None, got {column!r}")
    bar_heights: Mapping[str, float] | None = None
    if isinstance(bar_height, Mapping):
        bar_heights = {
            str(key): _parse_bar_height(value) for key, value in bar_height.items()
        }
        bar_height = None
    elif bar_height is not None:
        bar_height = _parse_bar_height(bar_height)
    if visible_rows is not None and (
        isinstance(visible_rows, bool)
        or not isinstance(visible_rows, int)
        or visible_rows < 1
    ):
        raise ValueError(f"visible_rows must be a positive int, got {visible_rows!r}")
    return _single(
        _Layer(
            table,
            x_start,
            "gantt",
            (y,),
            None,
            x_axis,
            y_axis,
            x_title,
            y_title,
            x_scale,
            None,
            downsample,
            x_end=x_end,
            by=by,
            y_label=y_label,
            bar_labels=bool(bar_labels),
            bar_height=bar_height,
            bar_heights=bar_heights,
            color_map=(
                {str(key): str(value) for key, value in color_discrete_map.items()}
                if color_discrete_map
                else None
            ),
            visible_rows=visible_rows,
            visible_span=_parse_span(table, x_start, visible_span),
        ),
        title,
        tooltip,
        legend_position,
        wheel,
        animation,
        _Events(on_click, on_legend_click, on_relayout),
    )


def choropleth(
    table: Table,
    locations: str,
    color: str,
    geojson: Mapping[str, Any] | str,
    feature_id_key: str = "id",
    name_key: str | None = None,
    title: str | None = None,
    color_scale: Sequence[str] | None = None,
    range_color: Sequence[float] | None = None,
    projection: Projection | None = "mercator",
    x_title: str | None = None,
    y_title: str | None = None,
    tooltip: bool | Sequence[TooltipPart] | None = None,
    legend_position: LegendPosition | None = None,
    x_axis: AxisRef | None = None,
    y_axis: AxisRef | None = None,
    border_color: str | None = None,
    border_width: float | None = None,
    wheel: Wheel | None = None,
    animation: Animation | None = None,
    on_click: ClickHandler | None = None,
    on_legend_click: LegendClickHandler | None = None,
    on_relayout: RelayoutHandler | None = None,
) -> Plot:
    """
    Color the regions of a map, such as countries or counties, by a value
    from each row of a table. Rows are matched to the GeoJSON features whose
    id is in ``locations``, and a color bar beside the plot shows what the
    colors mean. Hovering a region lists its name and value.

    The outlines are sent to the browser once, and every update of a ticking
    table only recolors them. Zoomed out, outlines are simplified to the
    pixel, and regions too small to see are merged into cells of about a
    pixel, colored by their mean, so maps of many thousands of detailed
    regions stay quick to draw.

    Examples:
        Countries, by a value per ISO code in a table::

            choropleth(
                stats, locations="Iso", color="Gdp", geojson=countries,
                feature_id_key="properties.ISO_A3", name_key="NAME",
            )

        Cities over the map, on the same axes::

            layer(
                choropleth(rates, locations="Fips", color="Rate", geojson=counties),
                scatter(cities, x="Lon", y="Lat"),
            )

    Args:
        table: The table to plot, a row per region. Ticking tables recolor
            the map live.
        locations: The column of each row's region id, matched against each
            feature's id. Numbers are matched as they print, so pad codes that
            start with zeros, such as FIPS codes, as strings.
        color: The numeric column whose value colors each row's region.
            Regions without a row, or with a null value, are drawn in the
            theme's color for missing values.
        geojson: A GeoJSON ``FeatureCollection`` of polygons and multipolygons,
            as a dict or JSON text, or the URL of one, which the browser
            fetches. Coordinates are longitude and latitude.
        feature_id_key: Where each feature's id is: "id", the default, or a
            property, as "properties.NAME", like plotly's ``featureidkey``.
        name_key: The property naming each region in tooltips, such as
            "name". Defaults to its id.
        title: Optional title for the plot.
        color_scale: The colors of the values, from lowest to highest, as CSS
            colors spaced evenly. Defaults to the theme's, Plasma.
        range_color: The (min, max) values the ends of the color scale stand
            for, so colors do not shift as a ticking table's extremes move.
            Defaults to the range of the values.
        projection: How longitude and latitude are placed: "mercator", the
            default, as web maps are, or "equirectangular", latitude straight
            up. Either way the map keeps its shape as the plot is sized. Pass
            None for GeoJSON that is not longitude and latitude, such as a
            floor plan, which is drawn on plain x and y axes.
        x_title: Title for the x axis. Defaults to "Longitude" with a
            projection, and to none without. Pass an empty string to hide it.
        y_title: Title for the y axis. Defaults to "Latitude" for a
            projection.
        tooltip: What to draw while hovering the plot. True lists the hovered
            region's name and value and outlines it, and False draws nothing.
            To choose, pass the parts to draw, as :func:`line` takes.
        legend_position: Where to draw the legend of plots layered over the
            map, as :func:`line` takes.
        x_axis: The x axis to draw against, for layering with :func:`layer`,
            as :func:`line` takes.
        y_axis: The y axis to draw against, as :func:`line` takes. Plots
            layered on the map's axes share its projection.
        border_color: The CSS color of the regions' outlines. Defaults to the
            plot's background.
        border_width: The width of the regions' outlines, in pixels. Zero
            draws none.
        wheel: What the mouse wheel does: "zoom", the default, or "pan".
        animation: Fade regions to their new colors when the table changes,
            rather than jump: True for the default of 300 milliseconds, or how
            long it takes, in milliseconds. Defaults to False.
        on_click: Called when the plot area is clicked, not dragged, with a
            dict: ``x`` and ``y``, where it was on the first axes, and
            ``points``, what the tooltip shows there. Each point is a dict of
            its ``series``, ``layer`` (its index in a :func:`layer`),
            ``type``, ``x``, and ``y``; ``open``, ``high``, ``low``, and
            ``close`` for bars; ``x_end`` and ``category`` for gantt bars;
            and ``name`` and ``value`` for map regions. Instants are Java
            Instants.
        on_legend_click: Called when a legend entry is clicked, with a dict
            of its ``series``, ``layer``, and whether it was ``hidden``.
            Clicking an entry hides or shows its series, and double clicking
            shows it alone, or every series again. Return False to keep the
            series as they are.
        on_relayout: Called once a zoom, pan, or reset settles, with the
            range each axis shows, as ``[min, max]`` by axis name: "x" and
            "y", and any others, such as "y2". Not called as the plot follows
            a ticking table.

    Returns:
        The plot, to render, or to draw with others with :func:`layer`.
    """
    for name, column in (("locations", locations), ("color", color)):
        if not isinstance(column, str) or not column:
            raise ValueError(f"{name} must be a column name, got {column!r}")
    if projection is not None and projection not in _PROJECTIONS:
        raise ValueError(
            f"projection must be one of {list(_PROJECTIONS)} or None, got {projection!r}"
        )
    geojson_text: str | None = None
    geojson_url: str | None = None
    if isinstance(geojson, str):
        if geojson.lstrip().startswith(("{", "[")):
            geojson_text = geojson
        else:
            geojson_url = geojson
    elif isinstance(geojson, Mapping):
        geojson_text = json.dumps(geojson, separators=(",", ":"))
    else:
        raise ValueError(
            f"geojson must be a GeoJSON dict, JSON text, or a URL, got {type(geojson).__name__}"
        )
    if not isinstance(feature_id_key, str) or not feature_id_key:
        raise ValueError(
            f"feature_id_key must be 'id' or a property, got {feature_id_key!r}"
        )
    scale: tuple[str, ...] | None = None
    if color_scale is not None:
        if isinstance(color_scale, str):
            raise ValueError("color_scale must be a list of CSS colors")
        scale = tuple(str(each) for each in color_scale)
        if not scale:
            raise ValueError("color_scale needs at least one color")
    value_range = (
        tuple(_parse_range("range_color", range_color))
        if range_color is not None
        else None
    )
    if border_width is not None and float(border_width) < 0:
        raise ValueError(f"border_width must not be negative, got {border_width!r}")
    is_geographic = projection is not None
    return _single(
        _Layer(
            table,
            locations,
            "choropleth",
            (color,),
            None,
            x_axis,
            y_axis,
            # Without a projection there is no column to name an axis after
            x_title if x_title is not None else "Longitude" if is_geographic else "",
            y_title if y_title is not None else "Latitude" if is_geographic else "",
            None,
            MercatorScale() if projection == "mercator" else None,
            # Outlines are simplified in the browser, where they are
            False,
            geojson_text=geojson_text,
            geojson_url=geojson_url,
            feature_id_key=feature_id_key,
            name_key=name_key,
            unwrap_longitude=is_geographic,
            color_scale=scale,
            range_color=value_range,  # type: ignore[arg-type]
            border_color=border_color,
            border_width=None if border_width is None else float(border_width),
        ),
        title,
        tooltip,
        legend_position,
        wheel,
        animation,
        _Events(on_click, on_legend_click, on_relayout),
    )


def _parse_bar_height(value: Any) -> float:
    height = float(value)
    if not 0 < height <= 1:
        raise ValueError(f"bar_height must be above 0 and at most 1, got {value!r}")
    return height


def _parse_span(table: Table, column: str, span: Any) -> float | None:
    """
    A span along x in plot units: nanoseconds for an Instant column, from a
    duration, and the number itself for a numeric one.
    """
    if span is None:
        return None
    if table.definition[column].data_type.j_name == "java.time.Instant":
        if isinstance(span, (int, float)) and not isinstance(span, bool):
            nanos = int(span)
        else:
            nanos = int(to_j_duration(span).toNanos())
        if nanos <= 0:
            raise ValueError(f"visible_span must be a positive duration, got {span!r}")
        return float(nanos)
    if isinstance(span, bool) or not isinstance(span, (int, float)) or not span > 0:
        raise ValueError(
            f"visible_span must be a positive number for numeric column {column}, got {span!r}"
        )
    return float(span)


def _parse_camera(camera: Camera | None) -> dict[str, float] | None:
    if camera is None:
        return None
    if not isinstance(camera, Mapping):
        raise ValueError(f"camera must be a dict of camera settings, got {camera!r}")
    unknown = [key for key in camera if key not in _CAMERA_KEYS]
    if unknown:
        raise ValueError(
            f"Unknown camera keys {unknown}; expected some of {list(_CAMERA_KEYS)}"
        )
    parsed = {
        key: float(camera[key]) for key in _CAMERA_KEYS if camera.get(key) is not None
    }
    if "distance" in parsed and parsed["distance"] <= 0:
        raise ValueError(f"camera distance must be positive, got {parsed['distance']}")
    if "fov" in parsed and not 0 < parsed["fov"] < 180:
        raise ValueError(
            f"camera fov must be between 0 and 180 degrees, got {parsed['fov']}"
        )
    return parsed


def _parse_range(key: str, value: Sequence[float] | None) -> list[float] | None:
    if value is None:
        return None
    if isinstance(value, (str, Mapping)) or len(value) != 2:
        raise ValueError(f"{key} must be a (min, max) pair, got {value!r}")
    low, high = float(value[0]), float(value[1])
    if not low < high:
        raise ValueError(f"{key} must have its min below its max, got {value!r}")
    return [low, high]


def _pair_columns(
    y: str | Sequence[str], z: str | Sequence[str]
) -> tuple[list[str], list[str]]:
    """Pairs y and z columns into series, repeating a single column to match the other."""
    ys, zs = _as_list(y), _as_list(z)
    if len(ys) == 1 and len(zs) > 1:
        ys = ys * len(zs)
    elif len(zs) == 1 and len(ys) > 1:
        zs = zs * len(ys)
    if len(ys) != len(zs):
        raise ValueError(
            f"y and z name {len(ys)} and {len(zs)} columns; pass one of each per series, or a single column to share"
        )
    if not ys:
        raise ValueError("A 3D plot needs at least one y and z column")
    return ys, zs


def _plot_3d(
    table: Table,
    type: SeriesType,
    x: str,
    y: str | Sequence[str],
    z: str | Sequence[str],
    title: str | None,
    x_title: str | None,
    y_title: str | None,
    z_title: str | None,
    color: str | Sequence[str] | None,
    size: float | None,
    tooltip: bool,
    legend_position: LegendPosition,
    camera: Camera | None,
    show_axes: bool,
    point_scaling: PointScaling,
    depth_fade: float,
    x_range: Sequence[float] | None,
    y_range: Sequence[float] | None,
    z_range: Sequence[float] | None,
    animation: Animation | None = None,
) -> ui.BaseElement:
    if not isinstance(tooltip, bool):
        raise ValueError(f"tooltip must be a bool for a 3D plot, got {tooltip!r}")
    if legend_position not in _LEGEND_POSITIONS:
        raise ValueError(
            f"legend_position must be one of {list(_LEGEND_POSITIONS)}, got {legend_position!r}"
        )
    if point_scaling not in _POINT_SCALINGS:
        raise ValueError(
            f"point_scaling must be one of {list(_POINT_SCALINGS)}, got {point_scaling!r}"
        )
    ys, zs = _pair_columns(y, z)
    colors = None if color is None else _as_list(color)
    if colors is not None and len(colors) not in (1, len(ys)):
        raise ValueError(
            f"color has {len(colors)} entries for {len(ys)} series; pass one color, or one per series"
        )
    if size is not None and float(size) < 0:
        raise ValueError(f"size must not be negative, got {size!r}")
    # The name must match the key in the mapping in GigaplotPlugin.ts
    return ui.BaseElement(
        "deephaven_plugin_gigaplot.gigaplot",
        # 3D data is not downsampled, so the whole table is sent
        table=table,
        x=x,
        y=ys,
        z=zs,
        type=type,
        title=title,
        x_title=x_title,
        y_title=y_title,
        z_title=z_title,
        color=None if colors is None else colors * (len(ys) if len(colors) == 1 else 1),
        size=None if size is None else float(size),
        tooltip=tooltip,
        legend_position=legend_position,
        camera=_parse_camera(camera),
        show_axes=bool(show_axes),
        point_scaling=point_scaling,
        depth_fade=min(1.0, max(0.0, float(depth_fade))),
        x_range=_parse_range("x_range", x_range),
        y_range=_parse_range("y_range", y_range),
        z_range=_parse_range("z_range", z_range),
        animation=_parse_animation(animation),
    )


def scatter3d(
    table: Table,
    x: str,
    y: str | Sequence[str],
    z: str | Sequence[str],
    title: str | None = None,
    x_title: str | None = None,
    y_title: str | None = None,
    z_title: str | None = None,
    color: str | Sequence[str] | None = None,
    size: float | None = None,
    tooltip: bool = True,
    legend_position: LegendPosition = "overlay",
    camera: Camera | None = None,
    show_axes: bool = True,
    point_scaling: PointScaling = "fixed",
    depth_fade: float = 0.0,
    x_range: Sequence[float] | None = None,
    y_range: Sequence[float] | None = None,
    z_range: Sequence[float] | None = None,
    animation: Animation | None = None,
) -> ui.BaseElement:
    """
    Plot columns of a table as points in 3D. Drag to rotate, scroll to zoom,
    and double click to reset the camera. Hovering a point lists its values.

    Args:
        table: The table to plot. Ticking tables update the plot live. 3D data
            is not downsampled, so the whole table is sent to the client;
            filter or ``tail`` large tables first.
        x: The column to use for x values.
        y: The column, or columns, to use for y values.
        z: The column, or columns, to use for z values. Series ``i`` is made
            of ``x``, ``y[i]``, and ``z[i]``; a single y or z column is shared
            by every series. A series is named after its z column, or its y
            column when several series share one z column.
        title: Optional title for the plot.
        x_title: Title for the x axis. Defaults to the x column name. Pass an
            empty string to hide it.
        y_title: Title for the y axis. Defaults to the y column name when
            there is one.
        z_title: Title for the z axis. Defaults to the z column name when
            there is one.
        color: A CSS color for every series, or one per series. Defaults to
            the theme's colorway.
        tooltip: Mark the point under the cursor and list its x, y, and z.
        legend_position: Where to draw the legend: "overlay" across the top of
            the plot, or "right" beside it.
        camera: Where the camera starts, and returns to on double click. See
            :class:`Camera`. Drag to rotate and scroll to zoom.
        show_axes: Draw the box, its gridlines, and its labels.
        x_range: A fixed (min, max) for the x axis. Defaults to the data's
            extent, which follows a ticking table.
        y_range: A fixed (min, max) for the y axis.
        z_range: A fixed (min, max) for the z axis.
        size: Point diameter in pixels. Defaults to the theme's point size.
        point_scaling: "fixed" draws every point at ``size``. "perspective"
            draws points at ``size`` at the center of the box and scales them
            with distance, so nearer points look bigger.
        depth_fade: How much the farthest points fade, from 0, not at all, to
            1, fully transparent.
        animation: Move points to their new positions when the table changes,
            rather than jump: True for the default of 300 milliseconds, or how
            long it takes, in milliseconds. Defaults to False.

    Returns:
        The plot element.
    """
    return _plot_3d(
        table,
        "scatter3d",
        x,
        y,
        z,
        title,
        x_title,
        y_title,
        z_title,
        color,
        size,
        tooltip,
        legend_position,
        camera,
        show_axes,
        point_scaling,
        depth_fade,
        x_range,
        y_range,
        z_range,
        animation,
    )


def line3d(
    table: Table,
    x: str,
    y: str | Sequence[str],
    z: str | Sequence[str],
    title: str | None = None,
    x_title: str | None = None,
    y_title: str | None = None,
    z_title: str | None = None,
    color: str | Sequence[str] | None = None,
    width: float | None = None,
    tooltip: bool = True,
    legend_position: LegendPosition = "overlay",
    camera: Camera | None = None,
    show_axes: bool = True,
    depth_fade: float = 0.0,
    x_range: Sequence[float] | None = None,
    y_range: Sequence[float] | None = None,
    z_range: Sequence[float] | None = None,
    animation: Animation | None = None,
) -> ui.BaseElement:
    """
    Plot columns of a table as lines in 3D, joining each series' points in
    table order. Drag to rotate, scroll to zoom, and double click to reset the
    camera. Hovering a vertex lists its values.

    Args:
        table: The table to plot. Ticking tables update the plot live. 3D data
            is not downsampled, so the whole table is sent to the client;
            filter or ``tail`` large tables first.
        x: The column to use for x values.
        y: The column, or columns, to use for y values.
        z: The column, or columns, to use for z values. Series ``i`` is made
            of ``x``, ``y[i]``, and ``z[i]``; a single y or z column is shared
            by every series. A series is named after its z column, or its y
            column when several series share one z column.
        title: Optional title for the plot.
        x_title: Title for the x axis. Defaults to the x column name. Pass an
            empty string to hide it.
        y_title: Title for the y axis. Defaults to the y column name when
            there is one.
        z_title: Title for the z axis. Defaults to the z column name when
            there is one.
        color: A CSS color for every series, or one per series. Defaults to
            the theme's colorway.
        tooltip: Mark the point under the cursor and list its x, y, and z.
        legend_position: Where to draw the legend: "overlay" across the top of
            the plot, or "right" beside it.
        camera: Where the camera starts, and returns to on double click. See
            :class:`Camera`. Drag to rotate and scroll to zoom.
        show_axes: Draw the box, its gridlines, and its labels.
        x_range: A fixed (min, max) for the x axis. Defaults to the data's
            extent, which follows a ticking table.
        y_range: A fixed (min, max) for the y axis.
        z_range: A fixed (min, max) for the z axis.
        width: Line width in pixels. Defaults to the theme's line width.
        depth_fade: How much the farthest parts of the lines fade, from 0, not
            at all, to 1, fully transparent.
        animation: Move points to their new positions when the table changes,
            rather than jump: True for the default of 300 milliseconds, or how
            long it takes, in milliseconds. Defaults to False.

    Returns:
        The plot element.
    """
    return _plot_3d(
        table,
        "line3d",
        x,
        y,
        z,
        title,
        x_title,
        y_title,
        z_title,
        color,
        width,
        tooltip,
        legend_position,
        camera,
        show_axes,
        "fixed",
        depth_fade,
        x_range,
        y_range,
        z_range,
        animation,
    )


def _pie_slices(
    table: Table,
    names: str,
    values: str | None,
    max_slices: int | None,
    sort: bool,
    other_label: str,
) -> Table:
    """
    A pie's slices: the total of ``values``, or the count of rows, per value
    of ``names``, labelled as text, leaving out totals that are not
    positive. With ``max_slices``, only the largest are kept, and one more
    row, labelled ``other_label``, totals the rest. Every step follows a
    ticking table.
    """
    if values is None:
        totals = table.count_by(_PIE_VALUE, by=[names])
    else:
        totals = table.agg_by([agg.sum_(f"{_PIE_VALUE} = {values}")], by=[names])
    slices = (
        totals.where(f"!isNull({_PIE_VALUE}) && {_PIE_VALUE} > 0")
        .update_view(
            f"{_PIE_LABEL} = isNull({names}) ? `null` : String.valueOf({names})"
        )
        .view([_PIE_LABEL, _PIE_VALUE])
    )
    if max_slices is None:
        return slices.sort_descending(_PIE_VALUE) if sort else slices
    largest = slices.sort_descending(_PIE_VALUE).head(max_slices)
    # The label is a table of its own, so it is never written into a formula
    label = new_table([string_col(_PIE_LABEL, [other_label])])
    other = (
        slices.agg_by(
            [agg.sum_(f"{_PIE_TOTAL} = {_PIE_VALUE}"), agg.count_(_PIE_COUNT)]
        )
        .join(
            largest.agg_by(
                [
                    agg.sum_(f"{_PIE_SHOWN_TOTAL} = {_PIE_VALUE}"),
                    agg.count_(_PIE_SHOWN_COUNT),
                ]
            ),
            on=[],
        )
        .where(f"{_PIE_COUNT} > {_PIE_SHOWN_COUNT}")
        .update_view(f"{_PIE_VALUE} = {_PIE_TOTAL} - {_PIE_SHOWN_TOTAL}")
        .join(label, on=[])
        .view([_PIE_LABEL, _PIE_VALUE])
    )
    # Unsorted, the largest slices keep the order their names first appear in
    shown = largest if sort else slices.where_in(largest, cols=[_PIE_LABEL])
    return merge([shown, other])


def _parse_text_info(text_info: str | Sequence[PieTextPart]) -> list[str]:
    if isinstance(text_info, str):
        parts = [] if text_info == "none" else text_info.split("+")
    else:
        parts = list(text_info)
    unknown = [part for part in parts if part not in _PIE_TEXT_PARTS]
    if unknown:
        raise ValueError(
            f"Unknown text_info parts {unknown}; expected some of {list(_PIE_TEXT_PARTS)}, joined with '+', or 'none'"
        )
    return parts


@ui.component
def _pie(
    table: Table,
    names: str,
    values: str | None,
    max_slices: int | None,
    sort: bool,
    other_label: str,
    props: dict[str, Any],
) -> ui.BaseElement:
    # Summed once per input, so rendering the pie again does not aggregate again
    slices = ui.use_memo(
        lambda: _pie_slices(table, names, values, max_slices, sort, other_label),
        [table, names, values, max_slices, sort, other_label],
    )
    # The name must match the key in the mapping in GigaplotPlugin.ts
    return ui.BaseElement(
        "deephaven_plugin_gigaplot.gigaplot", type="pie", table=slices, **props
    )


def pie(
    table: Table,
    names: str,
    values: str | None = None,
    title: str | None = None,
    labels: Mapping[str, str] | None = None,
    color_discrete_sequence: Sequence[str] | None = None,
    color_discrete_map: Mapping[str, str] | None = None,
    opacity: float | None = None,
    hole: float | None = None,
    text_info: str | Sequence[PieTextPart] = "percent",
    sort: bool = True,
    direction: PieDirection = "clockwise",
    rotation: float = 0,
    max_slices: int | None = 100,
    other_label: str = "Other",
    tooltip: bool = True,
    legend_position: LegendPosition = "right",
    animation: Animation | None = None,
    on_click: ClickHandler | None = None,
    on_legend_click: LegendClickHandler | None = None,
) -> ui.BaseElement:
    """
    Plot the share of a total each category of a table has, as the slices of
    a pie. Values are summed per category on the server, so the table can
    have any number of rows, and a ticking table updates the pie live, each
    category keeping its color as its slice grows, shrinks, and moves.
    Hovering a slice lists its value and share.

    Examples:
        Population by continent::

            pie(countries, names="Continent", values="Pop")

        A donut of the number of trades per exchange::

            pie(trades, names="Exchange", hole=0.5)

    Args:
        table: The table to plot, in any order. Rows sharing a value of
            ``names`` are one slice.
        names: The column of each row's category, which names its slice. Any
            type; slices are labelled with its values as text.
        values: The column of the values to sum per slice. Defaults to
            counting the rows of each category. Only positive totals are
            drawn.
        title: Optional title for the plot.
        labels: Names for columns in place of their own, such as
            ``{"Pop": "Population"}``, which tooltips list the values under.
        color_discrete_sequence: Colors for the slices in turn, in place of
            the theme's.
        color_discrete_map: Colors of slices by category, as CSS colors.
            Others take the colors in turn.
        opacity: Opacity of the slices, from 0, transparent, to 1, the
            default.
        hole: Fraction of the radius to cut out of the middle, from 0, a full
            pie, the default, to below 1, for a donut.
        text_info: What to write on each slice with room for it, a line each:
            "label", "value", or "percent", joined with "+" such as
            "label+percent", as in plotly, or a list of them, or "none".
            Defaults to "percent".
        sort: Order slices from largest to smallest, the default, or keep the
            order their categories first appear in.
        direction: Which way slices follow each other from the first:
            "clockwise", the default, or "counterclockwise".
        rotation: Degrees clockwise from 12 o'clock that the first slice
            starts at.
        max_slices: The most slices to draw. The rest are totalled in one
            more slice, labelled ``other_label``, so a table of many
            categories only sends what can be seen. Pass None to draw every
            category.
        other_label: The label of the slice the rest are totalled in.
        tooltip: Outline the slice under the cursor and list its value and
            share.
        legend_position: Where to list the slices: "right", the default,
            beside the pie, or "overlay" across the top.

        animation: Move slices to their new sizes when the table changes,
            rather than jump, growing what is new from nothing and shrinking
            what is gone away: True for the default of 300 milliseconds, or how
            long it takes, in milliseconds. Defaults to False.
        on_click: Called when a slice is clicked, with a dict of its pie's
            ``series``, and its ``label``, ``value``, and ``fraction`` of the
            total.
        on_legend_click: Called when a legend entry is clicked, with a dict
            of its ``label`` and whether it was ``hidden``. Clicking an entry
            hides or shows its slices, and the rest fill the pie; double
            clicking shows it alone, or every slice again. Return False to
            keep the slices as they are.
    Returns:
        The plot element.
    """
    if not isinstance(names, str) or not names:
        raise ValueError(f"names must be a column name, got {names!r}")
    if values is not None and (not isinstance(values, str) or not values):
        raise ValueError(f"values must be a column name or None, got {values!r}")
    for column in (names, values):
        if column is not None and column not in table.definition:
            raise ValueError(f"Column {column!r} is not in the table")
    if values == names:
        raise ValueError("names and values must be different columns")
    if hole is not None and not 0 <= float(hole) < 1:
        raise ValueError(f"hole must be at least 0 and below 1, got {hole!r}")
    if opacity is not None and not 0 <= float(opacity) <= 1:
        raise ValueError(f"opacity must be from 0 to 1, got {opacity!r}")
    if max_slices is not None and (
        isinstance(max_slices, bool)
        or not isinstance(max_slices, int)
        or max_slices < 1
    ):
        raise ValueError(
            f"max_slices must be a positive int or None, got {max_slices!r}"
        )
    if direction not in _PIE_DIRECTIONS:
        raise ValueError(
            f"direction must be one of {list(_PIE_DIRECTIONS)}, got {direction!r}"
        )
    if legend_position not in _LEGEND_POSITIONS:
        raise ValueError(
            f"legend_position must be one of {list(_LEGEND_POSITIONS)}, got {legend_position!r}"
        )
    if not isinstance(tooltip, bool):
        raise ValueError(f"tooltip must be a bool for a pie, got {tooltip!r}")
    _check_handler("on_click", on_click)
    _check_handler("on_legend_click", on_legend_click)
    value_label = "count" if values is None else values
    return _pie(
        table,
        names,
        values,
        max_slices,
        bool(sort),
        str(other_label),
        {
            "title": title,
            "value_label": (labels or {}).get(value_label, value_label),
            "hole": None if hole is None else float(hole),
            "sort": bool(sort),
            "direction": direction,
            "rotation": float(rotation),
            "text_info": _parse_text_info(text_info),
            "opacity": None if opacity is None else float(opacity),
            "colorway": (
                [str(color) for color in color_discrete_sequence]
                if color_discrete_sequence
                else None
            ),
            "color_map": (
                {str(key): str(value) for key, value in color_discrete_map.items()}
                if color_discrete_map
                else None
            ),
            "tooltip": tooltip,
            "legend_position": legend_position,
            "animation": _parse_animation(animation),
            "on_click": _client_handler(on_click, _from_client_event),
            "on_legend_click": _client_handler(on_legend_click, _from_client_event),
        },
    )


def _sankey_links(
    table: Table,
    source: str,
    target: str,
    value: str | None,
    max_links: int | None,
) -> Table:
    """
    A Sankey diagram's links: the total of ``value``, or the count of rows,
    per pair of ``source`` and ``target``, both named as text, leaving out
    totals that are not positive and links from a node to itself. With
    ``max_links``, only the largest are kept, in the order their pairs
    first appear, so links do not move as their ranks change. Every step
    follows a ticking table.
    """
    if value is None:
        totals = table.count_by(_SANKEY_VALUE, by=[source, target])
    else:
        totals = table.agg_by(
            [agg.sum_(f"{_SANKEY_VALUE} = {value}")], by=[source, target]
        )
    links = (
        totals.where(f"!isNull({_SANKEY_VALUE}) && {_SANKEY_VALUE} > 0")
        .update_view(
            [
                f"{_SANKEY_SOURCE} = isNull({source}) ? `null` : String.valueOf({source})",
                f"{_SANKEY_TARGET} = isNull({target}) ? `null` : String.valueOf({target})",
            ]
        )
        .where(f"!{_SANKEY_SOURCE}.equals({_SANKEY_TARGET})")
        .view([_SANKEY_SOURCE, _SANKEY_TARGET, _SANKEY_VALUE])
    )
    if max_links is None:
        return links
    largest = links.sort_descending(_SANKEY_VALUE).head(max_links)
    return links.where_in(largest, cols=[_SANKEY_SOURCE, _SANKEY_TARGET])


@ui.component
def _sankey(
    table: Table,
    source: str,
    target: str,
    value: str | None,
    max_links: int | None,
    props: dict[str, Any],
) -> ui.BaseElement:
    # Summed once per input, so rendering the diagram again does not aggregate again
    links = ui.use_memo(
        lambda: _sankey_links(table, source, target, value, max_links),
        [table, source, target, value, max_links],
    )
    # The name must match the key in the mapping in GigaplotPlugin.ts
    return ui.BaseElement(
        "deephaven_plugin_gigaplot.gigaplot", type="sankey", table=links, **props
    )


def _pixels(name: str, number: float | None, minimum: float) -> float | None:
    """``number`` as a float of at least ``minimum``, or None if it is None."""
    if number is None:
        return None
    if isinstance(number, bool) or not isinstance(number, (int, float)):
        raise ValueError(f"{name} must be a number, got {number!r}")
    if not number >= minimum:
        raise ValueError(f"{name} must be at least {minimum}, got {number!r}")
    return float(number)


def sankey(
    table: Table,
    source: str,
    target: str,
    value: str | None = None,
    title: str | None = None,
    labels: Mapping[str, str] | None = None,
    color_discrete_sequence: Sequence[str] | None = None,
    color_discrete_map: Mapping[str, str] | None = None,
    node_align: SankeyNodeAlign = "justify",
    node_width: float | None = None,
    node_padding: float | None = None,
    link_opacity: float | None = None,
    max_links: int | None = 1000,
    tooltip: bool = True,
    animation: Animation | None = None,
    on_click: ClickHandler | None = None,
) -> ui.BaseElement:
    """
    Plot flows between categories as a Sankey diagram: a node per category,
    and a band per pair of categories, from each ``source`` to its
    ``target``, as wide as the flow between them. Values are summed per pair
    on the server, so the table can have any number of rows, and a ticking
    table updates the diagram live, each node keeping its color as it grows,
    shrinks, and moves. Hovering a node lists what flows in and out of it,
    and hovering a link lists its flow.

    Flows chain through nodes that are both a target and a source, so a
    table of steps, such as budget to department and department to project,
    draws as columns left to right. Links that would close a loop are left
    out, as a diagram that flows one way cannot draw them.

    Examples:
        Energy from each source to each use::

            sankey(energy, source="From", target="To", value="TWh")

        The number of orders from each channel to each venue::

            sankey(orders, source="Channel", target="Venue")

    Args:
        table: The table to plot, in any order. Rows sharing a ``source`` and
            ``target`` are one link.
        source: The column of the category each row flows from. Any type;
            nodes are named with its values as text, so a value in both
            ``source`` and ``target`` is the same node.
        target: The column of the category each row flows to.
        value: The column of the values to sum per link. Defaults to
            counting the rows of each pair. Only positive totals are drawn,
            and rows flowing from a category to itself are left out.
        title: Optional title for the plot.
        labels: Names for columns in place of their own, such as
            ``{"TWh": "Energy"}``, which tooltips list link values under.
        color_discrete_sequence: Colors for the nodes in turn, in place of
            the theme's. Links take the color of the node they flow from.
        color_discrete_map: Colors of nodes by category, as CSS colors.
            Others take the colors in turn.
        node_align: Which column each node goes in: "justify", the default,
            puts nodes nothing flows out of in the last column, "left" puts
            each as far left as what flows into it allows, "right" as far
            right as what flows out of it allows, and "center" as "left",
            but nodes nothing flows into sit just before their first target.
        node_width: Width of each node in pixels. Defaults to 20.
        node_padding: Space between the nodes of a column in pixels,
            less where they would not fit. Defaults to 20.
        link_opacity: Opacity of the links, from 0, transparent, to 1.
            Defaults to 0.4, so links crossing show through.
        max_links: The most links to draw, the largest, so a table of many
            pairs only sends what can be seen. Pass None to draw every link.
        tooltip: Highlight the node or link under the cursor and list its
            values.

        animation: Move nodes and links to their new sizes when the table
            changes, rather than jump, growing what is new from nothing and
            shrinking what is gone away: True for the default of 300
            milliseconds, or how long it takes, in milliseconds. Defaults to
            False.
        on_click: Called when a node or link is clicked, with a dict of its
            ``kind``, "node" or "link", and its diagram's ``series``. A node
            also has its ``label``, and the totals flowing in and out of it,
            ``value_in`` and ``value_out``. A link has the ``source`` and
            ``target`` it flows between, and its ``value``.
    Returns:
        The plot element.
    """
    columns = {"source": source, "target": target, "value": value}
    for name, column in columns.items():
        if column is None and name == "value":
            continue
        if not isinstance(column, str) or not column:
            raise ValueError(f"{name} must be a column name, got {column!r}")
        if column not in table.definition:
            raise ValueError(f"Column {column!r} is not in the table")
    if source == target:
        raise ValueError("source and target must be different columns")
    if value in (source, target):
        raise ValueError("value must be a column other than source and target")
    if node_align not in _SANKEY_NODE_ALIGNS:
        raise ValueError(
            f"node_align must be one of {list(_SANKEY_NODE_ALIGNS)}, got {node_align!r}"
        )
    if link_opacity is not None and not 0 <= float(link_opacity) <= 1:
        raise ValueError(f"link_opacity must be from 0 to 1, got {link_opacity!r}")
    if max_links is not None and (
        isinstance(max_links, bool) or not isinstance(max_links, int) or max_links < 1
    ):
        raise ValueError(f"max_links must be a positive int or None, got {max_links!r}")
    if not isinstance(tooltip, bool):
        raise ValueError(f"tooltip must be a bool for a sankey, got {tooltip!r}")
    _check_handler("on_click", on_click)
    value_label = "count" if value is None else value
    return _sankey(
        table,
        source,
        target,
        value,
        max_links,
        {
            "title": title,
            "value_label": (labels or {}).get(value_label, value_label),
            "node_align": node_align,
            "node_width": _pixels("node_width", node_width, 1),
            "node_padding": _pixels("node_padding", node_padding, 0),
            "link_opacity": None if link_opacity is None else float(link_opacity),
            "colorway": (
                [str(color) for color in color_discrete_sequence]
                if color_discrete_sequence
                else None
            ),
            "color_map": (
                {str(key): str(value) for key, value in color_discrete_map.items()}
                if color_discrete_map
                else None
            ),
            "tooltip": tooltip,
            "animation": _parse_animation(animation),
            "on_click": _client_handler(on_click, _from_client_event),
        },
    )
