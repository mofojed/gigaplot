"""
Pies of trades, summed on the server as they tick.

`volume_pie` is a donut of the shares traded on each exchange, from a table
that grows ten times a second, so slices move as volumes do and exchanges
join as their first trades arrive. `trades_pie` counts the trades instead.
`symbols_pie` sums a million rows over ten thousand symbols, drawing the
twenty largest and totalling the rest in one slice, so only 21 rows are sent
to the browser.

Run it in a Deephaven server with the plugin installed, such as with
``exec(open("examples/pie_trades.py").read())``.
"""

from deephaven import dtypes, empty_table, time_table
import deephaven_plugin_gigaplot as gp

# A Java array, which formulas can index
EXCHANGES = dtypes.array(
    dtypes.string, ["NYSE", "Nasdaq", "CBOE", "IEX", "MEMX", "LSE", "Xetra", "TSE"]
)

trades = time_table("PT0.1s").update(
    [
        # Exchanges open in turn, one every ten seconds
        "Exchange = EXCHANGES[(int) (ii % Math.min(EXCHANGES.length, 2 + ii / 100))]",
        "Size = 100 * (1 + (int) ((ii * 7919) % 50))",
    ]
)

volume_pie = gp.pie(
    trades,
    names="Exchange",
    values="Size",
    hole=0.5,
    text_info="label+percent",
    labels={"Size": "Shares"},
    title="Volume by exchange",
)

trades_pie = gp.pie(trades, names="Exchange", title="Trades by exchange")

symbols = empty_table(1_000_000).update(
    [
        # Skewed toward the first symbols, as trading is
        "Symbol = `S` + (int) (10_000 * Math.pow(((ii * 7919) % 1_000_003) / 1_000_003.0, 8))",
        "Volume = 1 + (ii * 31) % 997",
    ]
)

symbols_pie = gp.pie(
    symbols,
    names="Symbol",
    values="Volume",
    max_slices=20,
    other_label="Other symbols",
    title="Volume by symbol",
)
