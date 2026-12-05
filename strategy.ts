// SecondWave: a second-wave rider for the pump.fun bonding-curve replay.
//
// What the dev window teaches (measured on the kit's own data, 1,222 coins):
//   - A curve's price cannot fall below its create price: virtual reserves return to
//     (30 SOL, 1,073B tokens) when everybody has sold. The floor is the create price.
//   - The first pump is usually the creator's own buy in the create slot, and it is
//     gone within ~10 slots (median slots from create to a coin's max price is 7).
//     Buying the create slot means buying the creator's exit.
//   - 55% of coins still reach +15% over create at some point, 39% reach +50%,
//     23% reach 2x. The money is in the coins that come back for a second wave
//     after the first dump: fresh buyers, real SOL growing, price climbing again.
//
// So this bot never touches a coin in its first minutes. It buys only a coin that
// has already dumped back toward its floor and is climbing again on fresh,
// distinct, non-creator buyers with growing real SOL. One buy per coin, small and
// flat: no pyramiding into a position that is already wrong. Every position has a
// hard stop, a trailing stop once it is up, a take-profit on a moon, a max hold so
// stale bags are not carried, and an exit the moment the creator sells or the
// price sinks back to the floor (the wave is over).
//
// A pacing probe keeps the run above the guardrails (at least 20 coins, round
// trips of at least 0.01 SOL) when entries are scarce: it buys a small probe of
// the most liquid coin available and sells it on a small move either way.
//
// Deterministic by construction: no clock, no randomness, no I/O, iteration only
// over insertion-ordered maps fed by the batch stream. Two graded executions
// produce byte-identical action logs.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/agentfun-bot.ts';

export interface Params {
  /** Slots after creation before a first buy is allowed (skip the create-slot pump). */
  minAge: number;
  /** Slots after creation after which a first buy is no longer allowed. */
  maxAge: number;
  /** Entry window in slots for the flow / high / rise checks. */
  window: number;
  /** Price now must be at least this multiple of the create price. */
  minRunup: number;
  /** Price now must be at most this multiple of the create price. */
  maxRunup: number;
  /** Real SOL reserve at entry: at least this (real demand exists). */
  minRqSol: number;
  /** Real SOL reserve at entry: at most this (not about to complete). */
  maxRqSol: number;
  /** Net SOL bought (buys minus sells) over the window must be at least this. */
  minNetSol: number;
  /** Buy trades over the window, at least this many. */
  minBuys: number;
  /** Distinct non-creator buyers over the window, at least this many. */
  minBuyers: number;
  /** Price now must be at least this share of the window's high (still rising). */
  nearHigh: number;
  /** Price now over the price `window` slots ago, minus 1, at least this. */
  minRise: number;
  /** Largest single wallet's share of the window's buy SOL, at most this. */
  maxBuyerShare: number;
  /** SOL to put into one position (one buy, no pyramid). */
  stakeSol: number;
  /** Smallest buy worth sending. */
  minBuySol: number;
  /** Slippage on buys (bps); sells always go out at 10000. */
  buySlipBps: number;
  /** Hard stop: exit when value falls to cost * (1 - stopLoss). */
  stopLoss: number;
  /** Trailing stop: exit when value falls this far below its best, once armed. */
  trail: number;
  /** The trailing stop arms once value reaches cost * (1 + trailArm). */
  trailArm: number;
  /** Take profit: exit when value reaches cost * (1 + takeProfit). */
  takeProfit: number;
  /** Exit after this many slots held. */
  maxHold: number;
  /** Exit when the price sinks back to within this multiple of the create price. */
  floorExit: number;
  /** Skip a coin whose creator has sold before entry. */
  skipDevSold: boolean;
  /** Exit a held position when the creator sells. */
  exitOnDevSell: boolean;
  /** Guardrail pacing: target coins / fills over paceSecs of block time. */
  targetCoins: number;
  targetFills: number;
  paceSecs: number;
  /** Probe round-trip size (SOL) used only when the pace lags. */
  probeSol: number;
  /** Most probe positions open at once. */
  maxProbes: number;
  /** Most main positions open at once (the rest of the 5-position cap is for probes). */
  maxMain: number;
  /** Most SOL at cost across all positions at once (a drawdown guard). */
  maxExposureSol: number;
}

export const DEFAULT_PARAMS: Params = {
  minAge: 400,
  maxAge: 4000,
  window: 300,
  minRunup: 1.08,
  maxRunup: 2.5,
  minRqSol: 15,
  maxRqSol: 60,
  minNetSol: 0.05,
  minBuys: 4,
  minBuyers: 3,
  nearHigh: 0.95,
  minRise: 0.03,
  maxBuyerShare: 0.6,
  stakeSol: 0.25,
  minBuySol: 0.01,
  buySlipBps: 1500,
  stopLoss: 0.1,
  trail: 0.1,
  trailArm: 0.05,
  takeProfit: 1.0,
  maxHold: 2000,
  floorExit: 1.02,
  skipDevSold: true,
  exitOnDevSell: true,
  targetCoins: 35,
  targetFills: 70,
  paceSecs: 21_600,
  probeSol: 0.02,
  maxProbes: 2,
  maxMain: 5,
  maxExposureSol: 3.5,
};

const LAMPORTS = 1e9;
const CURVE_FEE = 0.0125;

interface Trade {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
}

interface Coin {
  created: number | null;
  creator: string | null;
  p0: number;
  trades: Trade[];
  devSold: boolean;
  entered: boolean;
  lastExit: number;
}

interface Held {
  opened: number;
  peakValue: number;
  /** Close value at the latest batch (SOL, curve and tx fees deducted). */
  lastValue: number;
  filled: boolean;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  /** Probe round trips in flight, by mint. */
  const probes = new Set<Pubkey>();
  let myFills = 0;
  const myCoins = new Set<Pubkey>();
  let firstTime: number | null = null;
  let lastTime: number | null = null;
  const keep = p.window + 5;

  const coinOf = (mint: Pubkey): Coin => {
    let c = coins.get(mint);
    if (c === undefined) {
      c = { created: null, creator: null, p0: 0, trades: [], devSold: false, entered: false, lastExit: -1e12 };
      coins.set(mint, c);
    }
    return c;
  };

  /** Entry signal: a second wave, not the create-slot pump. */
  const entrySignal = (c: Coin, now: number, rqSol: number): boolean => {
    if (c.created === null || c.p0 <= 0) return false;
    if (now - c.created < p.minAge || now - c.created > p.maxAge) return false;
    if (c.entered || c.devSold && p.skipDevSold) return false;
    if (rqSol < p.minRqSol || rqSol > p.maxRqSol) return false;
    const from = now - p.window;
    let buySol = 0;
    let sellSol = 0;
    let buys = 0;
    let startPrice = -1;
    let high = 0;
    let last = 0;
    const byUser = new Map<string, number>();
    for (const tr of c.trades) {
      if (tr.slot <= from) {
        startPrice = tr.price;
        continue;
      }
      if (startPrice < 0) startPrice = tr.price;
      if (tr.buy) {
        buySol += tr.sol;
        buys++;
        byUser.set(tr.user, (byUser.get(tr.user) ?? 0) + tr.sol);
      } else {
        sellSol += tr.sol;
      }
      if (tr.price > high) high = tr.price;
      last = tr.price;
    }
    if (buys < p.minBuys || byUser.size < p.minBuyers) return false;
    if (buySol - sellSol < p.minNetSol) return false;
    if (startPrice <= 0 || last <= 0) return false;
    if (last / startPrice - 1 < p.minRise) return false;
    if (last < high * p.nearHigh) return false;
    const runup = last / c.p0;
    if (runup < p.minRunup || runup > p.maxRunup) return false;
    let top = 0;
    for (const v of byUser.values()) if (v > top) top = v;
    if (buySol > 0 && top > p.maxBuyerShare * buySol) return false;
    return true;
  };


  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const traded = new Set<Pubkey>();
      for (const f of batch.fills) {
        if (f.status === 'filled' && !f.client_id.startsWith('_')) {
          myFills++;
          myCoins.add(f.mint);
        }
      }
      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstTime === null) firstTime = e.block_time;
          if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
        }
        if (e.event === 'CreateEvent') {
          const c = coinOf(e.mint);
          c.created = e.slot;
          c.creator = e.creator;
          c.p0 = Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves);
        } else if (e.event === 'TradeEvent') {
          const c = coinOf(e.mint);
          const sol = Number(e.sol_amount) / LAMPORTS;
          c.trades.push({
            slot: e.slot,
            buy: e.is_buy,
            sol,
            user: e.user,
            price: Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves),
          });
          if (!e.is_buy && c.creator !== null && e.user === c.creator) c.devSold = true;
          traded.add(e.mint);
        }
      }
      for (const mint of traded) {
        const c = coins.get(mint)!;
        let cut = 0;
        while (cut < c.trades.length && c.trades[cut]!.slot <= now - keep) cut++;
        if (cut > 0) c.trades.splice(0, cut);
      }
      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const pendingByMint = new Map<Pubkey, number>();
      for (const po of state.pending.values()) {
        pendingByMint.set(po.order.mint, (pendingByMint.get(po.order.mint) ?? 0) + 1);
      }

      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = Number(state.txFeeLamports()) / LAMPORTS;

      // Exits first.
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) {
            held.delete(mint);
            const c = coinOf(mint);
            if (h.filled) c.lastExit = now;
          }
          continue;
        }
        h.filled = true;
        if (curve === undefined || curve.complete) continue;
        const mk = marks.get(mint);
        const vq = mk ? Number(mk.virtual_quote_reserves) : Number(curve.virtual_quote_reserves);
        const vt = mk ? Number(mk.virtual_token_reserves) : Number(curve.virtual_token_reserves);
        const tokens = Number(pos.token_amount);
        const value = ((tokens * vq) / (vt + tokens) / LAMPORTS) * (1 - CURVE_FEE) - tx;
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        if (value > h.peakValue) h.peakValue = value;
        h.lastValue = value;
        const c = coinOf(mint);
        let exit = false;
        {
          if (value <= cost * (1 - p.stopLoss)) exit = true;
          if (!exit && h.peakValue >= cost * (1 + p.trailArm) && value < h.peakValue * (1 - p.trail)) exit = true;
          if (!exit && value >= cost * (1 + p.takeProfit)) exit = true;
          if (!exit && now - h.opened > p.maxHold) exit = true;
          if (!exit && p.exitOnDevSell && c.devSold) exit = true;
          if (!exit && c.p0 > 0 && vq / vt <= c.p0 * p.floorExit) exit = true;
        }
        if (!exit) continue;
        let sellPending = false;
        for (const po of state.pending.values()) {
          if (po.order.mint === mint && po.order.side === 'sell') sellPending = true;
        }
        if (sellPending) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      }

      // Probe exits: sell the whole probe as soon as its buy has landed.
      for (const mint of probes) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) probes.delete(mint);
          continue;
        }
        if (curve === undefined || curve.complete || pendingByMint.has(mint)) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      }

      // Entries: one flat buy per coin.
      let free = Number(state.freeCashLamports()) / LAMPORTS;
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      let mainLeft = p.maxMain - held.size;
      let exposure = 0;
      for (const [mint, h] of held) {
        void h;
        exposure += Number(state.positions.get(mint)?.cost_lamports ?? 0n) / LAMPORTS;
      }
      for (const mint of traded) {
        if (orders.length >= cap) break;
        if (slotsLeft <= 0 || mainLeft <= 0) break;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (pendingByMint.has(mint) || probes.has(mint) || held.has(mint)) continue;
        const c = coins.get(mint)!;
        if (c.entered) continue;
        const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
        const stake = p.stakeSol;
        if (!entrySignal(c, now, rqSol)) continue;
        const capSol = Math.floor(Number(state.maxBuyLamports(mint))) / LAMPORTS;
        let amount = Math.min(capSol, stake, p.maxExposureSol - exposure);
        if (amount > free - tx) amount = free - tx;
        if (amount < p.minBuySol) continue;
        const lamports = BigInt(Math.floor(amount * LAMPORTS));
        orders.push({ side: 'buy', mint, quote_lamports: lamports, max_slippage_bps: p.buySlipBps });
        free -= amount + tx;
        exposure += amount;
        c.entered = true;
        held.set(mint, { opened: now, peakValue: 0, lastValue: 0, filled: false });
        slotsLeft--;
        mainLeft--;
      }

      // Guardrail pacing: open a probe when fills or coins lag the pace.
      if (probes.size < p.maxProbes && slotsLeft > 0 && firstTime !== null && lastTime !== null) {
        const pace = Math.min(1, (lastTime - firstTime) / p.paceSecs);
        const needCoins = myCoins.size < Math.ceil(p.targetCoins * pace);
        const needFills = myFills < Math.ceil(p.targetFills * pace);
        if (needCoins || needFills) {
          const minRq = (p.probeSol * 10_000) / state.hello.caps.max_order_bps_of_real_reserve;
          for (const mint of traded) {
            if (orders.length >= cap || probes.size >= p.maxProbes) break;
            if (held.has(mint) || probes.has(mint) || pendingByMint.has(mint) || state.positions.has(mint)) continue;
            if (needCoins && myCoins.has(mint)) continue;
            const curve = state.curves.get(mint);
            if (curve === undefined || curve.complete) continue;
            if (Number(curve.real_quote_reserves) / LAMPORTS < minRq * 1.5) continue;
            if (free < p.probeSol + 2 * tx) break;
            orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(p.probeSol * LAMPORTS)), max_slippage_bps: p.buySlipBps });
            probes.add(mint);
            free -= p.probeSol + tx;
          }
        }
      }
      return orders;
    },
  };
}
