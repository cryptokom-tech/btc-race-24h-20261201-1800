// Trend-gated breakout + dip-reclaim bot for the 24-hour cbBTC race.
//
// The race ranks net PnL over 1,440 one-minute bars and only counts
// entries with at least one filled trade and a maximum drawdown of at
// most 25%. A round trip at full size costs roughly 40 bps in fees,
// slippage and pool impact on this pool, so the bot trades rarely and
// only when a move looks large enough to clear that cost:
//
//   - Breakout entry: the bar close reaches the highest high of the
//     last 60 bars while the trend agrees (EMA60 above EMA240, EMA240
//     above its value 60 bars ago, close above EMA240). Buys 95% of
//     the cash on hand.
//   - Dip entry: the close sits at least 90 bps under the highest
//     high of the last 240 bars, has rebounded at least 15 bps over
//     the last 3 bars, and is no more than 100 bps under EMA240.
//     Buys 60% of the cash on hand.
//   - Exits: sell everything when the position is worth 140 bps
//     under its cost, or, once it has been at least 100 bps in
//     profit, when the close falls 80 bps under the highest close
//     since entry. Ten bars of cooldown follow every exit.
//   - Loss limit: once realised losses reach 18 USDC the bot stops
//     opening trades for the rest of the window, so a falling day
//     costs a bounded amount instead of a string of stopped trades.
//   - Guardrail fallback: if no order has filled by bar 1380, buy
//     150 USDC so the entry still meets the one-trade bar.
//
// Prices arrive as integers in every hello, batch and bar; the bot
// keeps its averages as scaled integers and compares in basis points
// by cross-multiplication. No clock, no network, no randomness: both
// graded executions answer every batch with the same orders.

import { runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const WARMUP_BARS = 250; // bars of history before the first decision
const BREAKOUT_LOOKBACK = 60;
const DIP_LOOKBACK = 240;
const DIP_MIN_BPS = 90n; // close at least this far under the 240-bar high
const REBOUND_BPS = 15n; // and at least this far above the close 3 bars back
const EMA_BAND_BPS = 100n; // and no more than this far under EMA240
const STOP_BPS = 140n; // exit 1.40% under cost
const ARM_BPS = 100n; // trailing exit arms at 1.00% profit
const TRAIL_BPS = 80n; // then exits 0.80% under the best close
const COOLDOWN_BARS = 10;
const LOSS_LIMIT = 18_000_000n; // 18 USDC of realised loss ends trading
const START_CASH = 1_000_000_000n; // 1,000 USDC in quote units
const FALLBACK_BAR = 1380;
const FALLBACK_NOTIONAL = 150_000_000n; // 150 USDC
const ENTRY_SLIPPAGE_BPS = 80;
const EXIT_SLIPPAGE_BPS = 300;
const SCALE = 1_000n; // averages are kept at price * SCALE
const BPS = 10_000n;

const closes: bigint[] = [];
const highs: bigint[] = [];
let ema60 = 0n; // scaled by SCALE
let ema240 = 0n; // scaled by SCALE
const ema240History: bigint[] = [];
let fills = 0;
let peakClose = 0n;
let cooldownUntil = -1;
let stopped = false;

function updateAverages(close: bigint): void {
  const scaled = close * SCALE;
  if (closes.length === 1) {
    ema60 = scaled;
    ema240 = scaled;
  } else {
    ema60 += ((scaled - ema60) * 2n) / 61n;
    ema240 += ((scaled - ema240) * 2n) / 241n;
  }
  ema240History.push(ema240);
}

// True when a is at least `bps` basis points above b: a * 10000 >= b * (10000 + bps).
function atLeastBpsAbove(a: bigint, b: bigint, bps: bigint): boolean {
  return a * BPS >= b * (BPS + bps);
}

// True when a is at least `bps` basis points below b: a * 10000 <= b * (10000 - bps).
function atLeastBpsBelow(a: bigint, b: bigint, bps: bigint): boolean {
  return a * BPS <= b * (BPS - bps);
}

function highestHigh(lookback: number): bigint {
  let top = 0n;
  for (let i = highs.length - 1 - lookback; i < highs.length - 1; i++) {
    if (highs[i] > top) top = highs[i];
  }
  return top;
}

function trendAgrees(close: bigint): boolean {
  if (ema240History.length <= 60) return false;
  const ema240Then = ema240History[ema240History.length - 61];
  return ema60 > ema240 && ema240 > ema240Then && close * SCALE > ema240;
}

function buy(notional: bigint): OrderInput {
  return {
    side: 'buy',
    symbol: SYMBOL,
    notional_quote_units: notional,
    max_slippage_bps: ENTRY_SLIPPAGE_BPS,
  };
}

function sellAll(qty: bigint): OrderInput {
  return { side: 'sell', symbol: SYMBOL, qty, max_slippage_bps: EXIT_SLIPPAGE_BPS };
}

function onBatch(state: BarsState, batch: { fills: { status: string }[] }): OrderInput[] {
  for (const fill of batch.fills) if (fill.status === 'filled') fills += 1;
  const bar = state.latest.get(SYMBOL);
  if (bar === undefined) return [];
  const close = BigInt(bar.c);
  closes.push(close);
  highs.push(BigInt(bar.h));
  updateAverages(close);
  const barIndex = closes.length - 1;
  if (barIndex < WARMUP_BARS) return [];

  const position = state.positions.get(SYMBOL);
  const qty = position?.qty ?? 0n;
  if (qty > 0n) {
    if (close > peakClose) peakClose = close;
    const cost = position?.cost ?? 0n;
    const value = state.value(SYMBOL, qty);
    if (cost > 0n && atLeastBpsBelow(value, cost, STOP_BPS)) {
      cooldownUntil = barIndex + COOLDOWN_BARS;
      return [sellAll(qty)];
    }
    if (
      cost > 0n &&
      atLeastBpsAbove(value, cost, ARM_BPS) &&
      atLeastBpsBelow(close, peakClose, TRAIL_BPS)
    ) {
      cooldownUntil = barIndex + COOLDOWN_BARS;
      return [sellAll(qty)];
    }
    return [];
  }

  if (stopped) return [];
  // Flat, so cash is the realised result: stop opening trades once
  // realised losses reach the limit.
  if (state.cash <= START_CASH - LOSS_LIMIT) {
    stopped = true;
    return [];
  }
  if (barIndex < cooldownUntil) return [];

  if (trendAgrees(close) && close >= highestHigh(BREAKOUT_LOOKBACK)) {
    peakClose = close;
    return [buy((state.cash * 95n) / 100n)];
  }

  const dipTop = highestHigh(DIP_LOOKBACK);
  const threeBack = closes[barIndex - 3];
  if (
    atLeastBpsBelow(close, dipTop, DIP_MIN_BPS) &&
    atLeastBpsAbove(close, threeBack, REBOUND_BPS) &&
    close * SCALE * BPS >= ema240 * (BPS - EMA_BAND_BPS)
  ) {
    peakClose = close;
    return [buy((state.cash * 60n) / 100n)];
  }

  if (barIndex === FALLBACK_BAR && fills === 0) {
    peakClose = close;
    return [buy(FALLBACK_NOTIONAL)];
  }
  return [];
}

await runBars({ onBatch });
