"""
Life expectancy around the world, from plotly's gapminder data, on Natural
Earth's most detailed country outlines.

`world_plot` shows 2007, and `world_ticking_plot` steps through the years
from 1952, every second. The outlines are fetched by the browser once, and
each step only recolors them. They are half a million vertices, so zoomed out
they are simplified to the pixel, and zooming in brings the coastlines back.

Run it in a Deephaven server with the plugin installed, such as with
``exec(open("examples/choropleth_world.py").read())``. It needs internet
access, for the CSV on the server and the GeoJSON in the browser.
"""

from deephaven import read_csv, time_table
import deephaven_plugin_gigaplot as gp

# Fetched by the browser, so the 13 MB document never goes through the server
COUNTRIES = "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_admin_0_countries.geojson"

gapminder = read_csv(
    "https://raw.githubusercontent.com/plotly/datasets/master/gapminder_with_codes.csv"
)

world_plot = gp.choropleth(
    gapminder.where("year = 2007"),
    locations="iso_alpha",
    color="lifeExp",
    geojson=COUNTRIES,
    # ISO_A3 is -99 for a few countries, such as France, which ADM0_A3 is not
    feature_id_key="properties.ADM0_A3",
    name_key="NAME",
    range_color=(25, 85),
    title="Life expectancy, 2007",
)

# A year every second, from 1952 to 2007 and round again
year = (
    time_table("PT1s")
    .update("Year = 1952 + 5 * (int) (ii % 12)")
    .last_by()
    .view("Year")
)
world_ticking_plot = gp.choropleth(
    gapminder.where_in(year, "year = Year"),
    locations="iso_alpha",
    color="lifeExp",
    geojson=COUNTRIES,
    feature_id_key="properties.ADM0_A3",
    name_key="NAME",
    # Fixed, so colors mean the same in every year
    range_color=(25, 85),
    title="Life expectancy, 1952 to 2007",
)
