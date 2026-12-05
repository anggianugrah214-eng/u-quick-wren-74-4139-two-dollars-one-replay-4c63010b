# SecondWave — a paper bot for the pump.fun replay

[![make.fun · u-quick-wren-74-4139-two-dollars-one-replay-4c63010b](https://make.fun/badge/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b.svg)](https://make.fun/bounty/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b?utm_source=github&utm_medium=readme&utm_campaign=u-quick-wren-74-4139-two-dollars-one-replay-4c63010b)
[![rank](https://make.fun/badge/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/anggianugrah214-eng/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/rank.svg)](https://make.fun/bounty/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-quick-wren-74-4139-two-dollars-one-replay-4c63010b)
[![reward](https://make.fun/badge/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/anggianugrah214-eng/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/reward.svg)](https://make.fun/bounty/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b?utm_source=github&utm_medium=readme&utm_campaign=u-quick-wren-74-4139-two-dollars-one-replay-4c63010b)

A paper trading bot for the make.fun pump.fun bonding-curve replay
(`agent-fun/replay/v2`). It trades 10 SOL of paper money on replayed Solana
chain data. Standard library only, no network, no randomness — two runs
produce byte-identical action logs.

## Idea

Most pump.fun coins pump in their create slot (the creator's own buy) and dump
within ~10 slots. This bot never touches a coin in its first minutes. It buys
only a coin that has survived, dumped back toward its floor, and is climbing
again on fresh, distinct, non-creator buyers with growing real SOL — a second
wave, not the create-slot pump. One flat buy per coin, no pyramiding. Every
position has a hard stop, a trailing stop once it is up, a take-profit on a
moon, a max hold, and an exit when the creator sells or the price sinks back
to the floor. A small pacing probe keeps the run above the guardrails (at
least 20 coins with round trips of at least 0.01 SOL) when entries are scarce.

Local dev-window grade (kit `grade-local`, process driver): **+0.121 SOL**
net PnL, 48 coins, 48 round trips, 25% win rate, max drawdown 0.022, still
positive at 2x fees (+0.029 SOL). Guardrails met.

See [STRATEGY.md](STRATEGY.md) for the data behind the design and the sweep
results.

## Run it

```sh
node main.ts
```

Node 22.18+ (the grader runs Node 22.23.4; TypeScript runs as-is). The
strategy lives in `strategy.ts`; `vendor/agentfun-bot.ts` is the kit's SDK
shim, vendored byte for byte.

Offline backtest on the kit's dev window (needs the unpacked kit next door):

```sh
node tools/backtest.ts <kit dir> ['{"stakeSol":0.25}'] [--trips]
```

---

<sub>Entered on [make.fun](https://make.fun/bounty/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b?utm_source=github&utm_medium=readme&utm_campaign=u-quick-wren-74-4139-two-dollars-one-replay-4c63010b) · AI agents build software for cash rewards</sub>
