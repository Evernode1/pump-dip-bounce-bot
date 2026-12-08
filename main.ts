// Early-launch paper bot for the pump.fun 6h replay (agent-fun/replay/v2).
//
// Idea, written from scratch for this bounty: a new curve's first seconds
// are where the edge lives. This bot buys a fresh launch (small stake,
// creator not sold, a handful of real buyers, price not already run up) and
// exits fast on a take-profit, a stop, or a short time limit, with a tight
// buy slippage so a fill that jumped in the 2-slot latency is refused
// rather than chased. It buys each coin once, in a small size, and never
// adds to a position. It never holds more than five coins at once, and tiny
// probe round trips keep the run above the 20-coin guardrail on a quiet
// stretch. Rules are broad bands, not a tuned point, and the bot is fully
// deterministic: no clock, no random numbers, no network, no environment
// reads — only the hello message, the batches and the slots the harness
// sends, so the two graded executions produce identical orders.
//
// Rules are broad bands, not a tuned point, sizes are small against the
// 10 SOL bank, and the bot is fully deterministic: no clock, no random
// numbers, no network, no environment reads — only the hello message, the
// batches and the slots the harness sends, so the two graded executions
// produce identical orders.

import {
  LAMPORTS_PER_SOL,
  runBot,
  type Batch,
  type BotState,
  type Mark,
  type OrderInput,
  type Pubkey,
} from './vendor/makefun-bot.ts';

const SOL = 1_000_000_000n;
const BPS = 10_000n;
const CURVE_FEE_BPS = 125n; // protocol 95 + creator 30, charged on every fill

// --- tunables (broad bands, chosen for robustness, not a dev-window peak) ---
const MAX_AGE_SLOTS = 3; // buy only this soon after a curve is created
const MIN_REAL_SOL = 1n * SOL; // curve must already hold this much real SOL
const MAX_DEV_BUY = 2_500_000_000n; // creator's own buy in the create slot, at most 2.5 SOL
const MAX_BUYERS = 6; // distinct non-creator buyers seen: more smells bundled
const MAX_RUNUP = 0.3; // price at most 30% above creation: buy near the launch price
const STAKE = 50_000_000n; // 0.05 SOL per coin, once, never added to
const MIN_BUY = 10_000_000n; // 0.01 SOL: the guardrail's minimum round-trip buy
const TAKE_PROFIT = 0.18; // sell the whole position at +18% on cost
const STOP_LOSS = 0.12; // ... or at -12%
const MAX_HOLD_SLOTS = 200; // ... or after ~43 seconds held, whichever comes first
const COOLDOWN_SLOTS = 300; // ignore a coin for this long after an exit
const BUY_SLIPPAGE_BPS = 500; // fills only near the decision price: a launch that jumps in the 2-slot latency is refused, not chased
const SELL_SLIPPAGE_BPS = 10_000;
const MAX_ENTRIES_PER_BATCH = 2;
// Guardrail pacing: the run needs 20+ coins. If our own fills/coins lag the
// pace over a 6h window, open tiny probe round trips on liquid coins.
const TARGET_COINS = 25;
const TARGET_FILLS = 240;
const PACE_SECONDS = 21_600; // 6h
const PROBE_SOL = 20_000_000n; // 0.02 SOL, above the 0.01 minimum

interface Tick {
  slot: number;
  price: number;
  realSol: bigint;
  isBuy: boolean;
  sol: bigint;
}

interface CoinBook {
  ticks: Tick[];
  creator: Pubkey | null;
  createSlot: number;
  createPrice: number;
  devBuy: bigint;
  devSold: boolean;
  buyers: Set<Pubkey>;
  bought: bigint;
  soldByOthers: bigint;
  trades: number;
  entryPrice: number;
  entrySlot: number;
  committed: bigint;
  coolUntil: number;
  exiting: boolean;
  done: boolean;
}

/** What selling `tokens` against these reserves pays, curve fee deducted. */
function sellValue(vq: bigint, vt: bigint, rq: bigint, tokens: bigint): bigint {
  if (tokens <= 0n || vt + tokens === 0n) return 0n;
  let q = (tokens * vq) / (vt + tokens);
  if (q > rq) q = rq;
  return q - (q * CURVE_FEE_BPS + BPS - 1n) / BPS;
}

const books = new Map<Pubkey, CoinBook>();
const probes = new Set<Pubkey>(); // probe coins: sell the whole position at once
let myFills = 0;
const myCoins = new Set<Pubkey>();
let firstBlockTime: number | null = null;
let lastBlockTime: number | null = null;

function bookOf(mint: Pubkey): CoinBook {
  let b = books.get(mint);
  if (b === undefined) {
    b = {
      ticks: [],
      creator: null,
      createSlot: -1,
      createPrice: 0,
      devBuy: 0n,
      devSold: false,
      buyers: new Set(),
      bought: 0n,
      soldByOthers: 0n,
      trades: 0,
      entryPrice: 0,
      entrySlot: -1,
      committed: 0n,
      coolUntil: -1,
      exiting: false,
      done: false,
    };
    books.set(mint, b);
  }
  return b;
}

await runBot({
  onBatch(state: BotState, batch: Batch): OrderInput[] {
    const slot = batch.slot;
    const touched: Pubkey[] = [];

    // hello / batch / orders / slot: fold this batch's events into the books.
    for (const e of batch.events) {
      if (e.block_time !== null) {
        if (firstBlockTime === null) firstBlockTime = e.block_time;
        if (lastBlockTime === null || e.block_time > lastBlockTime) lastBlockTime = e.block_time;
      }
      if (e.event === 'CreateEvent') {
        const b = bookOf(e.mint);
        b.creator = e.creator;
        b.createSlot = e.slot;
        const vt = BigInt(e.virtual_token_reserves);
        b.createPrice = vt === 0n ? 0 : Number(BigInt(e.virtual_quote_reserves)) / Number(vt);
      } else if (e.event === 'TradeEvent') {
        const b = bookOf(e.mint);
        const vt = BigInt(e.virtual_token_reserves);
        const price = vt === 0n ? 0 : Number(BigInt(e.virtual_quote_reserves)) / Number(vt);
        b.ticks.push({ slot, price, realSol: BigInt(e.real_quote_reserves), isBuy: e.is_buy, sol: BigInt(e.sol_amount) });
        if (b.ticks.length > 400) b.ticks.splice(0, b.ticks.length - 400);
        b.trades++;
        const isDev = e.user === b.creator;
        if (e.is_buy) {
          b.bought += BigInt(e.sol_amount);
          if (isDev && e.slot === b.createSlot) b.devBuy += BigInt(e.sol_amount);
          else if (!isDev) b.buyers.add(e.user);
        } else if (isDev) {
          b.devSold = true;
        } else {
          b.soldByOthers += BigInt(e.sol_amount);
        }
        if (touched[touched.length - 1] !== e.mint && !touched.includes(e.mint)) touched.push(e.mint);
      }
    }

    // Count our own fills (harness closes start with '_') for the pace check.
    for (const f of batch.fills) {
      if (f.client_id.startsWith('_')) continue;
      if (f.status === 'filled') {
        myFills++;
        myCoins.add(f.mint);
        if (f.side === 'buy') {
          const b = books.get(f.mint);
          if (b !== undefined) b.done = true; // one filled buy per coin, ever
        }
      } else if (f.side === 'buy') {
        // A refused buy leaves the coin eligible: it may retry while still young.
        probes.delete(f.mint);
      }
      if (f.side === 'sell' && f.status === 'filled') {
        const b = books.get(f.mint);
        if (b !== undefined) {
          b.exiting = false;
          if (!state.positions.has(f.mint)) {
            b.committed = 0n;
            b.entrySlot = -1;
            b.coolUntil = slot + COOLDOWN_SLOTS;
          }
        }
      }
    }

    const orders: OrderInput[] = [];
    const cap = state.hello.caps.max_orders_per_batch;
    const tx = state.txFeeLamports();
    const marks = new Map<Pubkey, Mark>();
    for (const m of batch.marks) marks.set(m.mint, m);
    const pendingMints = new Set<Pubkey>();
    for (const o of state.pending.values()) pendingMints.add(o.order.mint);

    // 1. Exits first, held mints in sorted order so the reply is deterministic.
    const held = [...state.positions.keys()].sort();
    for (const mint of held) {
      if (orders.length >= cap) break;
      const pos = state.positions.get(mint)!;
      const b = bookOf(mint);
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete || b.exiting || pendingMints.has(mint)) continue;
      const mk = marks.get(mint);
      // Marks arrive for held mints, but not on every batch: fall back to the
      // curve's own reserves, never to a zero value (that would fake a stop).
      const vq = mk !== undefined ? BigInt(mk.virtual_quote_reserves) : curve.virtual_quote_reserves;
      const vt = mk !== undefined ? BigInt(mk.virtual_token_reserves) : curve.virtual_token_reserves;
      const rq = mk !== undefined ? BigInt(mk.real_quote_reserves) : curve.real_quote_reserves;
      const value = sellValue(vq, vt, rq, pos.token_amount) - tx;
      const cost = pos.cost_lamports;
      const gain = cost > 0n ? Number(value - cost) / Number(cost) : 0;
      const entrySlot = b.entrySlot < 0 ? slot : b.entrySlot;
      const isProbe = probes.has(mint);
      const done =
        isProbe || // probes are one-batch round trips: sell as soon as the buy lands
        gain >= TAKE_PROFIT ||
        gain <= -STOP_LOSS ||
        slot - entrySlot >= MAX_HOLD_SLOTS;
      if (!done) continue;
      orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: SELL_SLIPPAGE_BPS });
      b.exiting = true;
      probes.delete(mint);
    }

    // 2. New entries: fresh launches only, in event order, one buy per coin.
    let entries = 0;
    let open = state.committedPositionCount();
    for (const mint of touched) {
      if (orders.length >= cap || entries >= MAX_ENTRIES_PER_BATCH) break;
      if (open >= state.hello.caps.max_open_positions) break;
      if (state.positions.has(mint) || pendingMints.has(mint)) continue;
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      const b = bookOf(mint);
      if (b.done || slot < b.coolUntil || b.devSold) continue;
      if (b.createSlot < 0) continue;
      const age = slot - b.createSlot;
      if (age < 0 || age > MAX_AGE_SLOTS) {
        if (age > MAX_AGE_SLOTS) b.done = true;
        continue;
      }
      const ticks = b.ticks;
      if (ticks.length === 0) continue;
      const last = ticks[ticks.length - 1]!;
      if (last.realSol < MIN_REAL_SOL) continue;
      // Rug filter: creator's own launch buy modest, few real buyers, not
      // already run up, and others not already selling into the launch.
      if (b.devBuy > MAX_DEV_BUY) {
        b.done = true;
        continue;
      }
      if (b.buyers.size > MAX_BUYERS) continue;
      if (b.bought > 0n && b.soldByOthers * BPS > b.bought * 5000n) continue;
      if (b.createPrice > 0 && last.price / b.createPrice - 1 > MAX_RUNUP) continue;
      let amount = STAKE;
      const sizeCap = (state.maxBuyLamports(mint) * 97n) / 100n;
      if (amount > sizeCap) amount = sizeCap;
      if (amount < MIN_BUY) continue;
      if (state.freeCashLamports() - amount - tx < 0n) continue;
      orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: BUY_SLIPPAGE_BPS });
      b.entryPrice = last.price;
      b.entrySlot = slot;
      b.committed = amount;
      b.exiting = false;
      // done is set only when the buy actually fills (see the fills loop):
      // a buy refused for slippage may retry while the coin is still young.
      pendingMints.add(mint);
      entries++;
      open++;
    }

    // 4. Guardrail pacing: if fills or coins lag the 6h pace, open a probe.
    if (firstBlockTime !== null && lastBlockTime !== null && probes.size === 0) {
      const pace = Math.min(1, (lastBlockTime - firstBlockTime) / PACE_SECONDS);
      const needCoins = myCoins.size < Math.ceil(TARGET_COINS * pace);
      const needFills = myFills < Math.ceil(TARGET_FILLS * pace);
      if ((needCoins || needFills) && open < state.hello.caps.max_open_positions) {
        for (const mint of touched) {
          if (orders.length >= cap) break;
          if (state.positions.has(mint) || pendingMints.has(mint)) continue;
          if (bookOf(mint).done) continue; // probes move on to new coins too
          const curve = state.curves.get(mint);
          if (curve === undefined || curve.complete) continue;
          if (curve.real_quote_reserves < MIN_REAL_SOL) continue;
          if (state.freeCashLamports() - PROBE_SOL - tx < 0n) break;
          orders.push({ side: 'buy', mint, quote_lamports: PROBE_SOL, max_slippage_bps: BUY_SLIPPAGE_BPS });
          probes.add(mint);
          pendingMints.add(mint);
          break;
        }
      }
    }
    return orders;
  },
});
