import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = fileURLToPath(new URL('../', import.meta.url));
const initialCash = 10_000_000_000n;
const transactionFee = 105_000n;
const initialTokens = 1_073_000_000_000_000n;
const constantProduct = initialTokens * 30_000_000_000n;
const creator = '9'.repeat(32);
const addresses = '2345678ABCDEFGHJKLMNPQRSTUVWXYZ';
const mint = index => addresses[index].repeat(32);
const emptyAccount = () => ({ cash_lamports: String(initialCash), positions: [] });

function hello(overrides = {}) {
  return {
    type: 'hello',
    protocol: 'agent-fun/replay/v2',
    seed: '12345',
    universe: {
      program: '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P',
      quote: 'SOL',
      mayhem: 'excluded',
      exclude_cashback: true,
      sample: { hash: 'sha256', modulus: 1, residue: 0 },
    },
    capital: { lamports: String(initialCash) },
    caps: {
      max_open_positions: 5,
      max_order_bps_of_real_reserve: 100,
      max_orders_per_batch: 16,
      shorts: false,
      leverage: false,
      ...overrides,
    },
    latency_slots: 2,
    fees: {
      protocol_bps_fallback: 95,
      creator_bps_fallback: 30,
      base_fee_lamports: '5000',
      priority_fee_lamports: '100000',
      failed_tx_bps: 200,
    },
  };
}

function create(asset) {
  return {
    event: 'CreateEvent', mint: asset, creator, user: creator,
    name: 'Protocol fixture', symbol: 'TEST', uri: '', bonding_curve: creator,
    virtual_token_reserves: String(initialTokens),
    virtual_sol_reserves: '30000000000', virtual_quote_reserves: '30000000000',
    real_token_reserves: '793100000000000', token_total_supply: '1000000000000000',
    token_program: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
    is_mayhem_mode: false, is_cashback_enabled: false,
    quote_mint: 'So11111111111111111111111111111111111111112',
    creator_fee_bps: '30', is_holder_reward: false, depth: 0,
    timestamp: '1700000100', slot: 100, block_time: 1700000100,
    signature: '3'.repeat(64), chain_seq: 0,
  };
}

function trade(asset, index, slot = 101 + index * 6) {
  const realQuote = BigInt(index + 1) * 250_000_000n;
  const virtualQuote = 30_000_000_000n + realQuote;
  const virtualTokens = constantProduct / virtualQuote;
  return {
    event: 'TradeEvent', mint: asset, is_buy: true,
    user: String(3 + index % 6).repeat(32), creator,
    sol_amount: '250000000', quote_amount: '250000000',
    token_amount: String(constantProduct / (virtualQuote - 250_000_000n) - virtualTokens),
    virtual_sol_reserves: String(virtualQuote), virtual_quote_reserves: String(virtualQuote),
    virtual_token_reserves: String(virtualTokens),
    real_sol_reserves: String(realQuote), real_quote_reserves: String(realQuote),
    real_token_reserves: String(virtualTokens - 279_900_000_000_000n),
    fee_recipient: creator, fee_basis_points: '95', fee: '2375000',
    creator_fee_basis_points: '30', creator_fee: '750000',
    track_volume: false, total_unclaimed_tokens: '0', total_claimed_tokens: '0',
    current_sol_volume: '0', last_update_timestamp: '0', ix_name: 'buy', mayhem_mode: false,
    cashback_fee_basis_points: '0', cashback: '0', buyback_fee_basis_points: '0', buyback_fee: '0',
    shareholders: [], quote_mint: 'So11111111111111111111111111111111111111112',
    holder_rewards_bps: '0', holder_rewards: '0', creator_fee_unclaimed: '0',
    timestamp: String(1700000000 + slot), slot, block_time: 1700000000 + slot,
    signature: '4'.repeat(64), chain_seq: index + 1,
  };
}

function batch(seq, slot, events = [], account = emptyAccount(), fills = [], marks = []) {
  return { type: 'batch', seq, slot, events, marks, fills, account };
}

function setup(count = 1, caps = {}, length = 13) {
  const assets = Array.from({ length: count }, (_, index) => mint(index));
  const messages = [hello(caps), batch(0, 100, assets.map(create))];
  for (let index = 0; index < length; index++) {
    const slot = 101 + index * 6;
    messages.push(batch(index + 1, slot, assets.map(asset => trade(asset, index))));
  }
  return messages;
}

function execute(messages, account = emptyAccount()) {
  const last = messages[messages.length - 1];
  const input = [...messages, { type: 'done', seq: (last.seq ?? 0) + 1, reason: 'end_of_data', account }];
  const result = spawnSync(process.execPath, [root + 'main.ts'], {
    cwd: root, env: {}, encoding: 'utf8', timeout: 15000,
    input: input.map(message => JSON.stringify(message)).join('\n') + '\n',
  });
  assert.equal(result.status, 0, result.stderr || String(result.error));
  const replies = result.stdout.trim() ? result.stdout.trim().split('\n').map(line => JSON.parse(line)) : [];
  assert.equal(replies.length, messages.filter(message => message.type === 'batch').length);
  return { replies, bytes: result.stdout };
}

function mark(asset, quote, slot) {
  const virtualQuote = BigInt(quote);
  const virtualTokens = constantProduct / virtualQuote;
  return {
    mint: asset, slot, virtual_quote_reserves: String(virtualQuote),
    virtual_token_reserves: String(virtualTokens),
    real_quote_reserves: String(virtualQuote - 30_000_000_000n),
    real_token_reserves: String(virtualTokens - 279_900_000_000_000n),
  };
}

test('hello and done require no stdout reply, with an empty environment', () => {
  assert.equal(execute([hello()]).bytes, '');
});

test('delays past CreateEvent, confirms momentum, and obeys the real-reserve cap', () => {
  const { replies } = execute(setup());
  assert.ok(replies.slice(0, -1).every(reply => reply.orders.length === 0));
  const orders = replies.at(-1).orders;
  assert.equal(orders.length, 1);
  assert.equal(orders[0].side, 'buy');
  assert.ok(BigInt(orders[0].quote_lamports) >= 10_000_000n);
  assert.ok(BigInt(orders[0].quote_lamports) <= 32_500_000n);
  assert.ok(orders[0].max_slippage_bps < 10000);
  for (const [index, reply] of replies.entries()) assert.equal(reply.seq, index);
});

test('counts pending buys against the five-position cap', () => {
  const messages = setup(6);
  messages.push(batch(14, 174));
  const { replies } = execute(messages);
  assert.equal(replies[13].orders.length, 5);
  assert.equal(new Set(replies[13].orders.map(order => order.mint)).size, 5);
  assert.equal(replies[14].orders.length, 0);
});

test('respects hello maximum orders even when more candidates qualify', () => {
  const { replies } = execute(setup(6, { max_orders_per_batch: 2 }));
  assert.equal(replies.at(-1).orders.length, 2);
  assert.ok(replies.every(reply => reply.orders.length <= 2));
});

test('does not enter a curve completed before confirmation', () => {
  const messages = setup(1, {}, 12);
  messages.push(batch(13, 169, [{
    event: 'CompleteEvent', mint: mint(0), user: creator, bonding_curve: creator,
    timestamp: '1700000169', quote_mint: 'So11111111111111111111111111111111111111112',
    slot: 169, block_time: 1700000169, signature: '5'.repeat(64), chain_seq: 13,
  }]));
  assert.ok(execute(messages).replies.every(reply => reply.orders.length === 0));
});

test('takes a partial profit, waits for its fill, then trails the runner deterministically', () => {
  const messages = setup();
  const initial = execute(messages);
  const buy = initial.replies.at(-1).orders[0];
  const spend = BigInt(buy.quote_lamports);
  const net = spend * 10000n / 10125n;
  const virtualTokens = constantProduct / 33_250_000_000n;
  const tokens = virtualTokens * net / (33_250_000_000n + net);
  const cash = initialCash - spend - transactionFee;
  const position = { mint: mint(0), token_amount: String(tokens), cost_lamports: String(spend) };
  const account = { cash_lamports: String(cash), positions: [position] };
  const buyFill = {
    client_id: buy.client_id, mint: mint(0), side: 'buy', status: 'filled', reason: null,
    decided_slot: 173, slot: 175, quote_lamports: String(spend), token_amount: String(tokens),
    fee_lamports: String(spend - net), tx_fee_lamports: String(transactionFee), fee_fallback: true,
  };
  messages.push(batch(14, 174));
  messages.push(batch(15, 175, [], account, [buyFill], [mark(mint(0), 33_250_000_000n + net, 175)]));
  messages.push(batch(16, 176, [], account, [], [mark(mint(0), 40_000_000_000n, 176)]));
  messages.push(batch(17, 177, [], account, [], [mark(mint(0), 40_000_000_000n, 177)]));
  const partial = execute(messages, account).replies.find(reply => reply.seq === 16).orders[0];
  assert.equal(partial.side, 'sell');
  assert.equal(BigInt(partial.token_amount), tokens * 61n / 100n);
  const remaining = tokens - BigInt(partial.token_amount);
  const afterPartial = {
    cash_lamports: String(cash + 27_000_000n - transactionFee),
    positions: [{ mint: mint(0), token_amount: String(remaining), cost_lamports: String(spend * remaining / tokens) }],
  };
  messages.push(batch(18, 178, [], afterPartial, [{
    client_id: partial.client_id, mint: mint(0), side: 'sell', status: 'filled', reason: null,
    decided_slot: 176, slot: 178, quote_lamports: '27000000', token_amount: partial.token_amount,
    fee_lamports: '300000', tx_fee_lamports: String(transactionFee), fee_fallback: true,
  }], [mark(mint(0), 40_000_000_000n, 178)]));
  messages.push(batch(19, 179, [], afterPartial, [], [mark(mint(0), 36_000_000_000n, 179)]));
  const first = execute(messages, afterPartial);
  const second = execute(messages, afterPartial);
  assert.equal(first.bytes, second.bytes);
  assert.equal(first.replies.find(reply => reply.seq === 17).orders.length, 0);
  const exit = first.replies.find(reply => reply.seq === 19).orders[0];
  assert.equal(exit.side, 'sell');
  assert.equal(BigInt(exit.token_amount), remaining);
});
