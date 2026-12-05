# Second-Wave Pocket

An experimental, deterministic paper bot for `agent-fun/replay/v2`.
This is a source-bundle entry; it does not create or contact a GitHub repository.

**Status: not submission-ready. The requested stress and concentration criteria are not met.**

## Strategy

- Track each mint from its `CreateEvent`; never buy on that event.
- Consider entries at ages 71–397 slots, with 2–6 SOL of real reserves.
- Require 13 trades, four recent trades, three non-creator buyers, three distinct trade slots,
  and at least eight slots of recent trading history.
- Over a 149-slot window, require at least 5% price appreciation, 0.7 SOL reserve growth,
  and 65% buy-side volume. Reject excessive single-buyer concentration and high reported fees.
- Aim for a fixed 0.063 SOL stake, clipped to 97% of the SDK's size cap. Never send less than
  0.01 SOL. Make only one opening attempt per mint, with no adds.
- Sell 61% at a fee-aware 23.5% gain, then 43% of the remainder at a 67% gain.
  Trail the remaining tokens 12.5% below their peak; the initial trail is 14%, armed at 9% profit.
  The hard loss limit is 22%. Exit after 79 slots or after prolonged inactivity.
- Use 775 bps buy slippage and 2,800 bps sell slippage, widening rejected exits only to 4,800 bps.
  Prioritize exits; rank simultaneous entries by momentum, liquidity growth and buyer breadth.
- Respect free cash, pending orders, five committed position slots and sixteen orders per batch.
  Stop opening positions after a 9% account drawdown.

The SDK handles `hello`, one reply with `orders` per `batch`, fills, pending orders, `slot`
latency and `done`. Curve completion is terminal; the harness closes its remaining position.
The bot reads no files or environment variables, makes no network calls, and uses neither
wall-clock time nor randomness. Diagnostics go only to stderr. The vendored SDK is byte-identical
to the kit's `sdk/ts/makefun-bot.ts`.

## Run and test

Node 22.18+ with native TypeScript stripping is sufficient. Nothing needs installing.

```sh
node main.ts < input.ndjson > replies.ndjson
node --test tests/protocol.test.mjs
```

Local grading uses the already-downloaded kit and the process driver:

```sh
node "$KIT/cli/makefun.mjs" grade-local --kit "$KIT" --bot . --driver process --worktree
node "$KIT/cli/makefun.mjs" grade-local --kit "$KIT" --bot . --driver process --worktree --stress 10 --stress-jobs 2
```

`KIT` is a development-shell path to the supplied kit; the bot itself does not read it.

## Validation status

Final local grading used `--driver process --worktree --stress 10 --stress-jobs 2` on the
supplied 128,058-event kit. Both dev executions reproduced their action log byte for byte.
All six protocol tests pass, including an empty environment, pending-order limits,
partial profit taking, completed curves and deterministic replies.

| Metric | Result |
| --- | ---: |
| Dev net PnL | +0.036171568 SOL |
| Fills / distinct mints | 84 / 39 |
| Qualifying round trips of at least 0.01 SOL | 39 |
| Maximum drawdown | 0.4173686% |
| Sharpe, hourly | 0.223850943 |
| Dev 90% PnL interval | -0.035376485 to +0.120546338 SOL |
| Top-three share of positive gains | 67.2919063% |
| Net PnL excluding the best three coins | -0.036207342 SOL |
| Net PnL at twice the fees | -0.012231053 SOL |
| Ten-copy stress median | -0.041056694 SOL |
| Stress p10 / p90 | -0.131023946 / +0.006600659 SOL |
| Stress copies losing money | 6 / 10 |
| Stress execution failures | 0 |

Stress percentiles above are the grader's reported order statistics, not recomputed interpolated
percentiles. The dev score exceeds all ten stress results. The basic trade-count and drawdown
guardrails pass, but the positive-stress-median, minority-loss and concentration requirements
fail; the 60–150-mint diversification target is also not reached.

Broader entries, longer confirmations, confirmation phases, different exit ladders, price-level
invalidation and a single confirmed add were tested and reverted when they underperformed.
The retained candidate has the highest dev PnL among those tested, not evidence of a robust edge.
Do not submit it as satisfying the requested robustness bar. The grader's transcript-free local
run also does not establish submission eligibility; transcript packaging belongs to the orchestrator.

Action log SHA-256: `711a544527c046266e5450b011754a48569f24e11ed5f8050d610741fb49b575`.

The final six-hour window is unseen and contains different coins. The design is causal and
mint-agnostic, but that is not evidence of a profitable out-of-sample strategy.

## Freshness anchor

```text
makefun anchor 1da7901fef5dfb40341e52c030a75494fd51ed01 round 34561987
```
