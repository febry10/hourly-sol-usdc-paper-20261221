// Washout Dip Buyer — Hourly SOL/USDC Paper Trading Challenge (Dec 21)
//
// A two-tier mean-reversion bot for the bars-replay/v1 harness (agent-fun/bars-replay/v1).
// It buys washouts — prices that have fallen hard off their recent high — and sells the
// bounce, staying mostly in cash in between. Long only, fully deterministic: it reads no
// clock, no environment and no randomness, so the two grading runs agree byte for byte.
//
// Why this shape (from the dev window, 2026-10-29 → 2026-11-03, 136 hourly bars):
//   - The dev window is a down market: every symbol fell 3–14%, equal-weight buy-and-hold
//     lost $869. The board's winners are all dip-buyers (top entry +$769 on 20 trades);
//     pure momentum entries score far lower. A washout measured from the *rolling high*
//     is what works: a close-to-close 48h dip of the same size earns nothing, while a
//     24h-high dip of 5%+ earns ~+$760 offline.
//   - The final window is only 72 bars and its regime is unknown. A deep-dip-only bot
//     makes just 3 trades in the quietest observed 72-bar stretch and would miss the
//     8-trade guardrail, so a small fast tier buys shallower 12h washouts to keep the
//     trade count up without risking much capital.
//
// Tiers (both evaluated on every bar's close, filled at the next bar's open):
//   DEEP — price >= 5% below its 24h rolling high. Size 25% of equity (the weight cap).
//          Take profit +3% vs entry, stop loss -6%, max hold 48 bars.
//   FAST — price >= 3% below its 12h rolling high AND 6h return <= -1.5% (still falling).
//          Size 6% of equity. Take profit +1.5%, stop loss -3%, max hold 12 bars.
// At most 5 open positions and 2 new buys per bar; sells are sent before buys; every
// order caps its slippage at 300 bps (tighter caps get fills refused on volatile memes,
// wider caps pay too much for the fill).
//
// Entry price is recovered from the position's cost basis (cost x (1 - fee) / qty), and
// the entry bar is the first batch the position appears in, so take-profit / stop-loss /
// max-hold are measured against the real fill, not the close the order was decided on.

import { BPS, runBars, type BarsState, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

/** Deep tier: washout off the 24h high that earns a buy. */
const DEEP_LOOKBACK = 24;
const DEEP_DIP_BPS = 500;
/** Deep tier sizing: 25% of equity (== the harness weight cap). */
const DEEP_SIZE_BPS = 2500;
const DEEP_TAKE_PROFIT_BPS = 300;
const DEEP_STOP_LOSS_BPS = 600;
const DEEP_MAX_HOLD_BARS = 48;

/** Fast tier: washout off the 12h high, still falling over 6h. */
const FAST_LOOKBACK = 12;
const FAST_DIP_BPS = 300;
const FAST_FALL_BPS = 150;
const FAST_FALL_BARS = 6;
const FAST_SIZE_BPS = 600;
const FAST_TAKE_PROFIT_BPS = 150;
const FAST_STOP_LOSS_BPS = 300;
const FAST_MAX_HOLD_BARS = 12;

/** At most this many symbols held at once, and this many new buys per bar. */
const MAX_POSITIONS = 5;
const MAX_NEW_BUYS = 2;
/** Slippage cap on every order: 3% past the close it was decided on. */
const MAX_SLIPPAGE_BPS = 300;

interface EntryTerms {
  takeProfitBps: number;
  stopLossBps: number;
  maxHoldBars: number;
}

interface Held {
  /** Fill price recovered from the cost basis, in raw price units (float). */
  entryPrice: number;
  /** Seq of the first batch the position appeared in. */
  entrySeq: number;
  terms: EntryTerms;
}

const DEEP_TERMS: EntryTerms = {
  takeProfitBps: DEEP_TAKE_PROFIT_BPS,
  stopLossBps: DEEP_STOP_LOSS_BPS,
  maxHoldBars: DEEP_MAX_HOLD_BARS,
};
const FAST_TERMS: EntryTerms = {
  takeProfitBps: FAST_TAKE_PROFIT_BPS,
  stopLossBps: FAST_STOP_LOSS_BPS,
  maxHoldBars: FAST_MAX_HOLD_BARS,
};

/** Each symbol's closes so far, oldest first (raw price units, as floats). */
const closes = new Map<string, number[]>();
/** Live positions, with the terms they were bought under. */
const held = new Map<string, Held>();

/** Highest close of the last `lookback` bars including the latest, or null. */
function rollingHigh(history: number[], lookback: number): number | null {
  if (history.length < lookback + 1) return null;
  let high = 0;
  for (let i = history.length - lookback - 1; i < history.length; i++) {
    const c = history[i]!;
    if (c > high) high = c;
  }
  return high;
}

/**
 * The fill price of a held position, from its cost basis: the notional spent, less the
 * fee, over the quantity received, converted back to raw price units.
 */
function entryPrice(state: BarsState, symbol: string, qty: bigint, cost: bigint): number {
  const meta = state.symbols.get(symbol)!;
  const feeBps = BigInt(state.hello.fees.fee_bps);
  const spend = (cost * (BPS - feeBps)) / BPS;
  // price = spend x 10^(qty_scale + price_scale) / (qty x 10^quote_scale), with the
  // multiplication done before the division so no intermediate truncates away.
  const price =
    (spend * 10n ** BigInt(meta.qty_scale + meta.price_scale)) /
    (qty * 10n ** BigInt(state.hello.capital.quote_scale));
  return Number(price);
}

/** Whether a held position exits on this close: take profit, stop loss, or max hold. */
function exits(heldPos: Held, close: number, seq: number): boolean {
  const retBps = ((close - heldPos.entryPrice) / heldPos.entryPrice) * 10_000;
  if (retBps >= heldPos.terms.takeProfitBps) return true;
  if (retBps <= -heldPos.terms.stopLossBps) return true;
  return seq - heldPos.entrySeq >= heldPos.terms.maxHoldBars;
}

await runBars({
  onBatch(state, batch) {
    // Fold this batch's bars into history, whether or not trading is open.
    for (const bar of batch.bars) {
      const history = closes.get(bar.symbol) ?? [];
      history.push(Number(bar.c));
      closes.set(bar.symbol, history);
    }

    // Sync held records with the account: a position that appears is new (its entry
    // price comes from its cost basis); one that vanished was sold or flattened. A
    // record pre-seeded below for a buy sent last batch has entryPrice 0 until its
    // fill lands: complete it from the cost basis the moment it appears.
    for (const [symbol, pos] of state.positions) {
      const existing = held.get(symbol);
      if (existing === undefined) {
        held.set(symbol, {
          entryPrice: entryPrice(state, symbol, pos.qty, pos.cost),
          entrySeq: state.seq,
          terms: DEEP_TERMS,
        });
      } else if (existing.entryPrice === 0) {
        existing.entryPrice = entryPrice(state, symbol, pos.qty, pos.cost);
        existing.entrySeq = state.seq;
      }
    }
    for (const symbol of [...held.keys()]) {
      if (!state.positions.has(symbol)) held.delete(symbol);
    }

    if (state.warmingUp) return [];

    const { caps, fees } = state.hello;
    const sells: SellInput[] = [];
    const buys: BuyInput[] = [];

    // Exits first: every held symbol whose terms say to leave. Only positions the
    // account actually holds can be sold (a pre-seeded record whose fill has not
    // landed yet is skipped: its entryPrice is still 0).
    for (const [symbol, pos] of state.positions) {
      const heldPos = held.get(symbol);
      const close = state.close(symbol);
      if (heldPos === undefined || heldPos.entryPrice === 0 || close === null) continue;
      if (exits(heldPos, Number(close), state.seq)) {
        sells.push({
          side: 'sell',
          symbol,
          qty: pos.qty,
          max_slippage_bps: MAX_SLIPPAGE_BPS,
        });
      }
    }

    // Entries: rank every unheld symbol by washout depth, deepest first, ties by
    // universe order (stable, deterministic).
    const openSlots =
      MAX_POSITIONS - (state.positions.size - sells.length);
    if (openSlots > 0) {
      const ranked: { symbol: string; depthBps: number; sizeBps: number; terms: EntryTerms }[] = [];
      for (let i = 0; i < state.hello.symbols.length; i++) {
        const symbol = state.hello.symbols[i]!.symbol;
        if (state.positions.has(symbol)) continue;
        const history = closes.get(symbol);
        if (history === undefined) continue;
        const close = Number(state.close(symbol));
        const high24 = rollingHigh(history, DEEP_LOOKBACK);
        if (high24 !== null) {
          const dipBps = ((high24 - close) / high24) * 10_000;
          if (dipBps >= DEEP_DIP_BPS) {
            ranked.push({ symbol, depthBps: dipBps, sizeBps: DEEP_SIZE_BPS, terms: DEEP_TERMS });
            continue;
          }
        }
        const high12 = rollingHigh(history, FAST_LOOKBACK);
        if (high12 !== null && history.length > FAST_FALL_BARS) {
          const dipBps = ((high12 - close) / high12) * 10_000;
          const sixAgo = history[history.length - FAST_FALL_BARS - 1]!;
          const fallBps = ((sixAgo - close) / sixAgo) * 10_000;
          if (dipBps >= FAST_DIP_BPS && fallBps >= FAST_FALL_BPS) {
            ranked.push({ symbol, depthBps: dipBps, sizeBps: FAST_SIZE_BPS, terms: FAST_TERMS });
          }
        }
      }
      ranked.sort((a, b) => b.depthBps - a.depthBps);

      // Buys: at most MAX_NEW_BUYS, each the smaller of its tier size and the weight
      // cap, out of the cash this reply has not spent yet.
      const byWeight = (BigInt(caps.max_weight_bps) * state.equity) / BPS;
      let cash = state.cash;
      let slots = openSlots;
      // Remember the terms of the buys sent, so the held record carries the right
      // tier once its fill lands: pre-seed it here (entryPrice 0 marks it pending)
      // and the sync at the top of the next onBatch completes it from the cost
      // basis. A buy the market refuses leaves no position, and the cleanup above
      // drops its pre-seed on the next batch.
      const sentTerms = new Map<string, EntryTerms>();
      for (const candidate of ranked) {
        if (slots <= 0 || buys.length >= MAX_NEW_BUYS) break;
        if (sells.length + buys.length >= caps.max_orders_per_bar) break;
        let slice = (BigInt(candidate.sizeBps) * state.equity) / BPS;
        if (slice > byWeight) slice = byWeight;
        if (slice > cash) slice = cash;
        if (slice === 0n || slice < BigInt(fees.min_notional_quote_units)) continue;
        buys.push({
          side: 'buy',
          symbol: candidate.symbol,
          notional_quote_units: slice,
          max_slippage_bps: MAX_SLIPPAGE_BPS,
        });
        sentTerms.set(candidate.symbol, candidate.terms);
        cash -= slice;
        slots--;
      }
      for (const [symbol, terms] of sentTerms) {
        const existing = held.get(symbol);
        if (existing !== undefined) existing.terms = terms;
        else held.set(symbol, { entryPrice: 0, entrySeq: state.seq + 1, terms });
      }
    }

    return [...sells, ...buys];
  },
});
