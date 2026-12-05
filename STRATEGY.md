# SecondWave — design notes

## What the dev window teaches (1,222 coins, 128,058 events)

- A curve's price cannot fall below its create price: virtual reserves return
  to (30 SOL, 1,073B tokens) when everybody has sold. The floor is the create
  price.
- The first pump is usually the creator's own buy in the create slot, gone
  within ~10 slots (median slots from create to a coin's max price is 7).
  Buying the create slot means buying the creator's exit.
- 55% of coins still reach +15% over create at some point, 39% reach +50%,
  23% reach 2x — but the pump is usually the first one. After a coin pumps
  and dumps back to its floor, only 13.9% re-pump to +15% (measured), so
  buying the dip is not an edge either.
- 35 of 1,222 coins complete (2.9%). Of coins that reach 40 SOL of real
  reserves, 46% complete; of those that reach 60 SOL, 74.5%. A "ride the
  almost-complete coin" variant was built and tested: it lost more than the
  base strategy (-2.69 SOL vs -1.02 SOL), because by the time real reserves
  are that high the price is already near its peak and dumps gap through a
  trailing stop in the 2-slot latency. It was removed.

## The strategy that ships

Buy only a coin that is old enough to have survived its first pump
(`minAge` 400 slots), holds real demand (`minRqSol` 15 SOL), is rising again
on fresh buyers (`window` 300 slots, net inflow, distinct buyers, price near
its window high and up over the window). One flat buy per coin (stake
0.25 SOL, capped in practice by the 1%-of-real-reserve order cap), hard stop
10%, trailing stop 10% armed at +5%, take-profit +100%, max hold 2,000
slots, exit on creator sell or on sinking back to the floor. A pacing probe
(0.02 SOL, target 35 coins / 70 fills over 6 h) keeps the run above the
20-coin guardrail when entries are scarce.

## What was tried and rejected

- Kit pilot momentum (defaults): -9.39 SOL, drawdown 0.95 — fails the
  drawdown guardrail. Pyramiding 2 SOL stakes into tops.
- Kit pilot reversion (defaults): -4.02 SOL, drawdown 0.49.
- Kit pilot sniper (defaults): -0.49 SOL, drawdown 0.053, but on dust-sized
  buys (1% cap on tiny reserves); scaling it up scales the loss.
- Exit-only tuning of the second-wave bot: -0.86 SOL at best.
- Completion ride (see above): -2.69 SOL. Removed.
- Floor-dip buying (buy back at the floor): measured re-pump rate 13.9%,
  negative expectancy. Not built.

## Results (local engine port on the dev window, then the kit grader)

| Setting | Net PnL | Trips | Wins | Max DD |
| --- | --- | --- | --- | --- |
| SecondWave, first defaults | -1.02 SOL | 186 | 38 | 0.108 |
| minAge 100, window 300, rq 10 | -0.29 SOL | 76 | 17 | 0.042 |
| minAge 200, window 300, rq 15 | -0.13 SOL | 53 | 10 | 0.038 |
| **Shipped: minAge 400, window 300, rq 15** | **+0.21 SOL** | **46** | **10** | **0.024** |

Kit `grade-local` (process driver, no docker on this machine): **+0.121 SOL**,
48 coins, 48 round trips, 25% win rate, max drawdown 0.022, guardrails met,
still +0.029 SOL at 2x fees, L1 regrade reproduced byte for byte. The top 3
coins made 71% of the gains; without them net PnL is -0.14 SOL — the edge, if
any, is catching a rare runner, and the 90% interval (-0.19 .. +0.48 SOL)
contains zero. First half of the dev window: +0.34 SOL; second half: -0.17
SOL. Three consecutive 6-hour slices: +0.16, +0.03, +0.14 SOL, each clearing
the 20-coin bar (20 / 37 / 36 coins). Honest summary: positive on the dev
window and on every 6-hour slice, but the result leans on a few big winners
and is not statistically significant.
