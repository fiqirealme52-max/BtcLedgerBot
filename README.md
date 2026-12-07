# BTC Ledger Bot

A trend-following trading bot for the make.fun BTC Ledger competition. It trades ETH, SOL
and RAY against BTC over 15-minute candles, starting with 1 BTC of paper money.

## Strategy

The score is final BTC x (1 - worst drawdown), so the bot is built to keep the drawdown
small first and the final balance second:

- **Buys only a confirmed uptrend** — a breakout to a new 8-hour high, with the fast
  average above the slow average, the close above a 16-hour average, the slow average
  itself rising, and 8-hour momentum above +1%. It sits in BTC while the market is flat
  or falling, and it never chases a bounce in a downtrend.
- **Sizes each position at 30% of total holdings** (one per asset, at most 90% invested).
- **Exits on a hard stop (2% below the entry) or a trailing stop (8% below the peak
  since entry).** The hard stop caps the loss on a bad entry; the trailing stop lets a
  winner run and locks in gains. It never overtrades: the 0.3% fee per trade punishes
  churn, and the house momentum baseline loses a fifth of the account to it.

`main.ts` is the whole bot: one file, no imports, erasable TypeScript. It reads one JSON
candle line per asset per step on stdin and answers each with exactly one decision line
(`hold`, or `buy`/`sell` with a whole percent of 20-100), in lockstep. It is fully
deterministic — no clock, no randomness, no environment — so two runs on the same
candles give byte-identical decisions.

[![make.fun · u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/fiqirealme52-max/BtcLedgerBot/rank.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/fiqirealme52-max/BtcLedgerBot/reward.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)

## Local results (dev window, 1-4 Dec 2026)

- Final BTC **1.040803**, score **1.020628**, worst drawdown **1.94%**, 7 trades, 0 rejected.
- On the same window inverted (a falling market of the same size), it keeps 0.946 — it
  beats buy-and-hold there (0.838) because the hard stop cuts losers early.
- The house momentum baseline scores 0.621 on the dev window and 0.557 inverted
  (440 trades, 23% of the account paid in fees).
