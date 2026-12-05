import {
  runBot,
  type Batch,
  type BotState,
  type Curve,
  type Mark,
  type OrderInput,
} from './vendor/makefun-bot.ts';

const CONFIG = {
  stake: 63_000_000n,
  minimumBuy: 10_000_000n,
  minimumAge: 71,
  maximumAge: 397,
  window: 149,
  minimumTrades: 13,
  minimumRecentTrades: 4,
  minimumBuyers: 3,
  minimumReserve: 2,
  maximumReserve: 6,
  minimumGrowth: 0.7,
  minimumRise: 0.05,
  maximumRise: 0.6,
  buyPressure: 0.65,
  maximumBuyerShare: 0.72,
  buySlippage: 775,
  sellSlippage: 2800,
  firstTarget: 1.235,
  firstPart: 61n,
  secondTarget: 1.67,
  secondPart: 43n,
  hardStop: 0.78,
  trailArm: 1.09,
  initialTrail: 0.86,
  runnerTrail: 0.875,
  staleSlots: 113,
  stallSlots: 79,
  maximumHold: 79,
  rotationAge: 79,
  maximumDrawdown: 0.09,
};

interface Observation {
  slot: number;
  price: number;
  reserve: number;
  amount: number;
  buy: boolean;
  user: string;
}

interface Coin {
  created: number;
  creator: string;
  trades: number;
  lastTrade: number;
  feeBps: bigint;
  entered: boolean;
  complete: boolean;
  tape: Observation[];
  entryScore: number;
}

interface Held {
  opened: number;
  unitCost: number;
  peak: number;
  peakSlot: number;
  stage: number;
  exiting: boolean;
  failures: number;
}

interface Signal {
  mint: string;
  score: number;
}

const coins = new Map<string, Coin>();
const held = new Map<string, Held>();
let serial = 0;
let equityPeak = 0;
let stopped = false;
const outcomes = new Map<string, number>();

function signal(coin: Coin, slot: number): number | null {
  if (coin.entered || coin.complete || slot - coin.created < CONFIG.minimumAge) return null;
  if (slot - coin.created > CONFIG.maximumAge) return null;
  if (coin.trades < CONFIG.minimumTrades) return null;
  const tape = coin.tape;
  const last = tape[tape.length - 1];
  if (!last || !last.buy || slot - last.slot > 2) return null;
  if (last.reserve < CONFIG.minimumReserve || last.reserve > CONFIG.maximumReserve) return null;
  let anchor = tape[0];
  const recent: Observation[] = [];
  for (const trade of tape) {
    if (trade.slot <= slot - CONFIG.window) anchor = trade;
    else recent.push(trade);
  }
  if (!anchor || recent.length < CONFIG.minimumRecentTrades) return null;
  if (last.slot - recent[0].slot < 8) return null;
  const rise = last.price / anchor.price - 1;
  const growth = last.reserve - anchor.reserve;
  if (rise < CONFIG.minimumRise || rise > CONFIG.maximumRise) return null;
  if (growth < CONFIG.minimumGrowth) return null;
  let bought = 0;
  let sold = 0;
  const buyers = new Map<string, number>();
  const slots = new Set<number>();
  for (const trade of recent) {
    slots.add(trade.slot);
    if (trade.buy) {
      bought += trade.amount;
      if (trade.user !== coin.creator && trade.amount >= 0.002) {
        buyers.set(trade.user, (buyers.get(trade.user) ?? 0) + trade.amount);
      }
    } else sold += trade.amount;
  }
  if (slots.size < 3 || buyers.size < CONFIG.minimumBuyers) return null;
  if (bought <= 0 || bought / (bought + sold) < CONFIG.buyPressure) return null;
  let largest = 0;
  for (const amount of buyers.values()) largest = Math.max(largest, amount);
  if (largest / bought > CONFIG.maximumBuyerShare) return null;
  if (coin.feeBps > 180n) return null;
  return rise * 3 + Math.min(growth, 8) * 0.055 + Math.min(buyers.size, 16) * 0.035
    + Math.log1p(last.reserve) * 0.012 - largest / bought * 0.06;
}

function liquidation(tokens: bigint, curve: Curve, mark: Mark | undefined, feeBps: bigint): bigint {
  const virtualQuote = mark ? BigInt(mark.virtual_quote_reserves) : curve.virtual_quote_reserves;
  const virtualTokens = mark ? BigInt(mark.virtual_token_reserves) : curve.virtual_token_reserves;
  const realQuote = mark ? BigInt(mark.real_quote_reserves) : curve.real_quote_reserves;
  if (tokens <= 0n || virtualTokens <= 0n) return 0n;
  let quote = tokens * virtualQuote / (tokens + virtualTokens);
  if (quote > realQuote) quote = realQuote;
  return quote - (quote * feeBps + 9999n) / 10000n;
}

function onBatch(state: BotState, batch: Batch): OrderInput[] {
  const touched = new Set<string>();
  for (const event of batch.events) {
    if (event.event === 'CreateEvent') {
      coins.set(event.mint, {
        created: event.slot,
        creator: event.creator,
        trades: 0,
        lastTrade: event.slot,
        feeBps: BigInt(state.hello.fees.protocol_bps_fallback + state.hello.fees.creator_bps_fallback),
        entered: false,
        complete: false,
        tape: [],
        entryScore: 0,
      });
      continue;
    }
    const coin = coins.get(event.mint);
    if (!coin) continue;
    if (event.event === 'CompleteEvent') {
      coin.complete = true;
      continue;
    }
    const price = Number(event.virtual_quote_reserves) / Number(event.virtual_token_reserves);
    if (!Number.isFinite(price) || price <= 0) continue;
    coin.trades++;
    coin.lastTrade = event.slot;
    coin.feeBps = BigInt(event.fee_basis_points) + BigInt(event.creator_fee_basis_points);
    coin.tape.push({
      slot: event.slot,
      price,
      reserve: Number(event.real_quote_reserves) / 1e9,
      amount: Number(event.sol_amount) / 1e9,
      buy: event.is_buy,
      user: event.user,
    });
    let trim = 0;
    while (trim + 1 < coin.tape.length && coin.tape[trim + 1].slot < batch.slot - CONFIG.window) trim++;
    if (trim > 0) coin.tape.splice(0, trim);
    if (coin.tape.length > 256) coin.tape.splice(0, coin.tape.length - 256);
    touched.add(event.mint);
  }

  for (const fill of batch.fills) {
    const outcome = `${fill.side}:${fill.status}:${fill.reason ?? 'ok'}`;
    outcomes.set(outcome, (outcomes.get(outcome) ?? 0) + 1);
    if (fill.side === 'buy' && fill.status === 'filled') {
      held.set(fill.mint, {
        opened: fill.slot,
        unitCost: Number(BigInt(fill.quote_lamports) + BigInt(fill.tx_fee_lamports)) / Number(fill.token_amount),
        peak: 1,
        peakSlot: fill.slot,
        stage: 0,
        exiting: false,
        failures: 0,
      });
    }
    if (fill.side !== 'sell') continue;
    const position = held.get(fill.mint);
    if (!position) continue;
    if (!state.positions.has(fill.mint)) held.delete(fill.mint);
    else if (fill.status === 'filled') {
      if (fill.client_id.startsWith('p1-')) position.stage = 1;
      if (fill.client_id.startsWith('p2-')) position.stage = 2;
      position.failures = 0;
    } else position.failures++;
  }

  const marks = new Map(batch.marks.map(mark => [mark.mint, mark]));
  const pending = new Set<string>();
  for (const order of state.pending.values()) pending.add(order.order.mint);
  const transactionFee = state.txFeeLamports();
  const ratios = new Map<string, number>();
  let equity = Number(state.cash);
  for (const [mint, position] of state.positions) {
    const curve = state.curves.get(mint);
    if (!curve) continue;
    const proceeds = liquidation(position.token_amount, curve, marks.get(mint), coins.get(mint)?.feeBps ?? 125n);
    equity += Math.max(0, Number(proceeds - transactionFee));
    const record = held.get(mint);
    if (record) {
      const ratio = Number(proceeds - transactionFee) / Number(position.token_amount) / record.unitCost;
      ratios.set(mint, ratio);
      if (ratio > record.peak) {
        record.peak = ratio;
        record.peakSlot = batch.slot;
      }
    }
  }
  equityPeak = Math.max(equityPeak, Number(state.hello.capital.lamports), equity);
  if (equity < equityPeak * (1 - CONFIG.maximumDrawdown)) stopped = true;

  const maximumOrders = Math.min(16, state.hello.caps.max_orders_per_batch);
  const orders: OrderInput[] = [];
  function sell(mint: string, tokens: bigint, tag: string, failures: number): void {
    if (tokens <= 0n || orders.length >= maximumOrders) return;
    orders.push({
      side: 'sell',
      client_id: `${tag}-${++serial}`,
      mint,
      token_amount: tokens,
      max_slippage_bps: Math.min(4800, CONFIG.sellSlippage + failures * 400),
    });
    pending.add(mint);
  }

  for (const [mint, position] of state.positions) {
    const record = held.get(mint);
    const coin = coins.get(mint);
    const curve = state.curves.get(mint);
    if (!record || !coin || !curve || curve.complete || coin.complete || pending.has(mint)) continue;
    const ratio = ratios.get(mint) ?? 0;
    const age = batch.slot - record.opened;
    const peakAge = batch.slot - record.peakSlot;
    const trailing = record.stage > 0 ? CONFIG.runnerTrail : CONFIG.initialTrail;
    const cut = record.peak >= CONFIG.trailArm && ratio < record.peak * trailing;
    const stalled = peakAge >= CONFIG.stallSlots && ratio < 1.08;
    if (record.exiting || stopped || ratio <= CONFIG.hardStop || cut || stalled
      || batch.slot - coin.lastTrade >= CONFIG.staleSlots || age >= CONFIG.maximumHold) {
      record.exiting = true;
      sell(mint, position.token_amount, 'exit', record.failures);
    } else if (record.stage === 0 && ratio >= CONFIG.firstTarget) {
      sell(mint, position.token_amount * CONFIG.firstPart / 100n, 'p1', record.failures);
    } else if (record.stage === 1 && ratio >= CONFIG.secondTarget) {
      sell(mint, position.token_amount * CONFIG.secondPart / 100n, 'p2', record.failures);
    }
  }

  if (stopped) return orders;
  const candidates: Signal[] = [];
  for (const mint of touched) {
    if (pending.has(mint) || state.positions.has(mint)) continue;
    const curve = state.curves.get(mint);
    const coin = coins.get(mint);
    if (!coin || !curve || curve.complete || state.maxBuyLamports(mint) < CONFIG.minimumBuy) continue;
    const score = signal(coin, batch.slot);
    if (score !== null) candidates.push({ mint, score });
  }
  candidates.sort((left, right) => right.score - left.score || (left.mint < right.mint ? -1 : left.mint > right.mint ? 1 : 0));
  let available = state.hello.caps.max_open_positions - state.committedPositionCount();
  let free = state.freeCashLamports() - transactionFee * BigInt(orders.length);
  if (available <= 0 && candidates.length > 0) {
    let weakest: string | null = null;
    let weakestRatio = Infinity;
    for (const [mint, record] of held) {
      const ratio = ratios.get(mint) ?? Infinity;
      if (pending.has(mint) || batch.slot - record.opened < CONFIG.rotationAge || record.stage > 0) continue;
      if (ratio > 1.035 || batch.slot - record.peakSlot < CONFIG.rotationAge) continue;
      if (candidates[0].score < (coins.get(mint)?.entryScore ?? 0) * 1.35 + 0.18) continue;
      if (ratio < weakestRatio) {
        weakest = mint;
        weakestRatio = ratio;
      }
    }
    if (weakest) {
      const record = held.get(weakest)!;
      record.exiting = true;
      sell(weakest, state.positions.get(weakest)!.token_amount, 'rotate', record.failures);
      free -= transactionFee;
    }
  }
  for (const candidate of candidates) {
    if (available <= 0 || orders.length >= maximumOrders) break;
    const cap = state.maxBuyLamports(candidate.mint) * 97n / 100n;
    const amount = cap < CONFIG.stake ? cap : CONFIG.stake;
    if (amount < CONFIG.minimumBuy || free < amount + transactionFee * 3n) continue;
    orders.push({
      side: 'buy',
      client_id: `entry-${++serial}`,
      mint: candidate.mint,
      quote_lamports: amount,
      max_slippage_bps: CONFIG.buySlippage,
    });
    const coin = coins.get(candidate.mint)!;
    coin.entered = true;
    coin.entryScore = candidate.score;
    available--;
    free -= amount + transactionFee;
  }
  return orders;
}

await runBot({
  onBatch,
  onDone() {
    console.error(JSON.stringify({ outcomes: Object.fromEntries(outcomes), stopped }));
  },
});
