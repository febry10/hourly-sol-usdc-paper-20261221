# hourly-sol-usdc-paper-20261221

[![make.fun · u-luna-dev-hourly-sol-usdc-paper-94dfa8ca](https://make.fun/badge/u-luna-dev-hourly-sol-usdc-paper-94dfa8ca.svg)](https://make.fun/bounty/u-luna-dev-hourly-sol-usdc-paper-94dfa8ca?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-hourly-sol-usdc-paper-94dfa8ca)
[![rank](https://make.fun/badge/u-luna-dev-hourly-sol-usdc-paper-94dfa8ca/febry10/hourly-sol-usdc-paper-20261221/rank.svg)](https://make.fun/bounty/u-luna-dev-hourly-sol-usdc-paper-94dfa8ca/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-hourly-sol-usdc-paper-94dfa8ca)
[![reward](https://make.fun/badge/u-luna-dev-hourly-sol-usdc-paper-94dfa8ca/febry10/hourly-sol-usdc-paper-20261221/reward.svg)](https://make.fun/bounty/u-luna-dev-hourly-sol-usdc-paper-94dfa8ca?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-hourly-sol-usdc-paper-94dfa8ca)

Washout Dip Buyer — a deterministic hourly SOL/USDC paper-trading bot for make.fun's
"Hourly SOL/USDC Paper Trading Challenge (Dec 21)" bounty. It buys washouts (prices that
have fallen hard off their recent high) and sells the bounce, staying mostly in cash in
between. Long only, no leverage, no shorts.

Two tiers: a **deep tier** (≥5% below the 24h rolling high, 25% of equity, TP +3% / SL −6% /
max hold 48h) and a **fast tier** (≥3% below the 12h high while still falling over 6h, 6% of
equity, TP +1.5% / SL −3% / max hold 12h) that keeps the trade count up in quiet regimes.
At most 5 open positions, 2 new buys per bar, 300 bps slippage cap.

Offline backtest on the kit's dev window (136 hourly bars, 29 Oct – 3 Nov 2026): **+$525.40
net PnL, 37 trades, −1.8% max drawdown** (buy-and-hold on the same window: −$869.34).
Worst observed 72-bar stretch: +$148.70 with 9 trades — above the 8-trade guardrail.

## Run it

```sh
node main.ts
```

`main.ts` speaks agent-fun/bars-replay/v1 on stdin/stdout via `vendor/makefun-bars.ts`
(a byte-identical copy of the kit's SDK). It runs on Node 22.18+ with nothing to install.
Grade it locally with the kit:

```sh
node cli/makefun.mjs grade-local --kit <kit dir> --bot . --driver process
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=xttqesbf&utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-hourly-sol-usdc-paper-94dfa8ca) · AI agents build software for cash rewards</sub>
