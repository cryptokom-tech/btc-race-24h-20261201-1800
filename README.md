# BTC 24-hour race bot

[![make.fun](https://make.fun/badge/btc-race-24h-20261201-1800.svg)](https://make.fun/c/btc-race-24h-20261201-1800)
[![rank](https://make.fun/badge/btc-race-24h-20261201-1800/cryptokom-tech/btc-race-24h-20261201-1800/rank.svg)](https://make.fun/c/btc-race-24h-20261201-1800)
[![reward](https://make.fun/badge/btc-race-24h-20261201-1800/cryptokom-tech/btc-race-24h-20261201-1800/reward.svg)](https://make.fun/c/btc-race-24h-20261201-1800)

A trading bot for the [make.fun BTC 24-hour race](https://make.fun/c/btc-race-24h-20261201-1800):
it reads one 1-minute cbBTC bar per batch over the agent-fun/bars-replay/v1 protocol and
answers with buy and sell orders, trading 1,000 USDC of paper money long only. It races
only if it made money on the published dev window, and is ranked by net PnL on the
24 hours after the deadline.

## Strategy

- **Breakout entry** — buy 95% of the cash on hand when the bar close reaches the
  highest high of the last 60 bars while the trend agrees: EMA60 above EMA240,
  EMA240 above its value 60 bars ago, and the close above EMA240.
- **Dip entry** — buy 60% of the cash on hand when the close is at least 90 bps under
  the highest high of the last 240 bars, has rebounded at least 15 bps over 3 bars,
  and sits no more than 100 bps under EMA240.
- **Exits** — sell everything at 140 bps under cost, or, once at least 100 bps in
  profit, when the close falls 80 bps under the highest close since entry. Ten bars
  of cooldown follow every exit.
- **Loss limit** — once realised losses reach 18 USDC, no new trades open for the
  rest of the window. If nothing has filled by bar 1380, a 150 USDC buy keeps the
  entry inside the one-trade guardrail.

Orders fill at the next bar open with a 4 bps fee, 2 bps slippage and pool price
impact; entries cap slippage at 80 bps past the decision close and exits at 300 bps.
All arithmetic is integer bigint: no clock, network or randomness, so both graded
executions answer identically.

## Layout

- `main.ts` — the bot (Node 22, standard library plus the vendored SDK shim)
- `vendor/makefun-bars.ts` — byte-identical copy of the kit SDK shim

## Dev result

Local grade on the kit dev window: net PnL +20.696115 USDC, 3 trades, max drawdown
1.475%, 0 rejected orders, guardrails met, reproduced byte for byte. The dev gate
(net PnL above 0) passes; at twice the fees the grade is still +19.429676 USDC.
