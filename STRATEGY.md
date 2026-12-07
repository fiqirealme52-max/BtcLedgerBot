# BtcLedgerBot — strategy

Score is **final BTC × (1 − worst drawdown)**, so drawdown control matters as
much as gains. A big win that gives back a fifth of the account scores below
simply holding. This bot is built to keep the drawdown small first and the
final balance second.

## When it buys

Only a **confirmed uptrend**, all four conditions at once:

- a breakout to a new **8-hour high**;
- the fast moving average (2 h) above the slow moving average (8 h);
- the close above the **16-hour** average;
- the slow average itself **rising**, and 8-hour momentum above **+1%**.

It sits in BTC while the market is flat or falling and never chases a bounce
in a downtrend. It needs 96 closes before its entry filters are armed, so it
misses the first ~16 hours of a move.

## How much it buys

Each position is **30% of total holdings**, one per asset, at most 90%
invested. The other 10% stays in BTC as a buffer.

## When it sells

- **Hard stop:** 2% below the entry price.
- **Trailing stop:** 8% below the peak since entry.

There is no moving-average-crossover exit: on 15-minute candles it whipsaws
in a grinding uptrend and costs more in fees than it saves (tested — the score
fell from 1.054 to 1.008 with it on).

## Costs and discipline

Every trade pays a **0.3% fee** and fills at the next candle's open, so the
bot never overtrades. It never re-enters right after being stopped out. It
mirrors the harness's exact BigInt ledger (equity, fills, fees, pending-order
resolution) so its own position tracking never drifts from the replay.

## Determinism

No clock, no randomness, no environment input. The same candle stream always
gives the same decisions — two runs are byte-identical.

## Local results (practice window, 1–4 Dec)

- Dev window (alts +7–10% vs BTC): final BTC **1.040803**, score
  **1.020628**, worst drawdown **1.94%**, 7 trades (5 buys, 2 sells),
  0 rejected, fees 0.0091 BTC.
- Same window inverted (falling market): final 0.9727, score 0.9461,
  drawdown 2.73% — beats buy-and-hold there (0.838) because the hard stop
  cuts losers early.
- House momentum baseline for comparison: 0.621 dev / 0.557 inverted,
  440 trades, 23% of the account paid in fees.
