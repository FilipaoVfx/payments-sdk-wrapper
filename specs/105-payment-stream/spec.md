# Spec: Real-time payment status streaming (issue #105)

## Problem

Payment status is polled manually. High-frequency payment applications need
low-latency status feedback without aggressive polling, which wastes resources
and increases Horizon API load.

## Decisions (resolved with stakeholder)

| Decision | Choice | Rationale |
|---|---|---|
| Transport | Horizon native SSE via `@stellar/stellar-sdk` `CallBuilder.stream()` | Zero new dependencies; real SSE; satisfies issue requirement |
| Consumer API | Typed `EventEmitter` (`stream.on('payment.completed', cb)`) | Node-idiomatic; strong typing via generic event map |
| Scope | Both `watchAccount(pubkey)` and `watchPayment(hash)` | Covers account-wide feeds and single-transaction tracking |
| Prerequisite | Minimal build fix landed first (separate commit) | Feature builds on green `tsc` |

## Functional requirements

- **FR-1** `PaymentStream` class wraps the SSE lifecycle (connect, message, error, close).
- **FR-2** Typed events: `payment.pending`, `payment.completed`, `payment.failed`.
  Additional lifecycle events: `stream.reconnecting`, `stream.closed`, `stream.error`.
- **FR-3** Auto-reconnect on connection drop with configurable exponential
  back-off (`initialDelayMs`, `maxDelayMs`, `maxRetries`). Resumes from the last
  seen `paging_token` (cursor) so no events are lost across reconnects.
- **FR-4** All event payloads have exported TypeScript definitions.
- **FR-5** Single-call subscription:
  - `client.payments.watchAccount(pubkey, options?)` → `PaymentStream`
  - `client.payments.watchPayment(txHash, options?)` → `PaymentStream`
- **FR-6** `stream.close()` tears down the SSE connection and cancels pending
  reconnect timers. Idempotent.

## Behavioural contract

### watchAccount(pubkey)

1. Emits `payment.pending` once when the subscription is established.
2. Opens `server.payments().forAccount(pubkey).cursor('now').stream(...)`.
3. Each incoming payment record → `payment.completed` with typed payload.
4. Connection error → `stream.error` (non-terminal), then `stream.reconnecting`
   with attempt count, then reconnect from last cursor.
5. Back-off exhausted → `payment.failed` (reason `RECONNECT_EXHAUSTED`) and
   `stream.closed`.

### watchPayment(txHash)

1. Direct lookup `server.transactions().transaction(hash).call()`:
   - found + `successful: true` → `payment.completed`, close.
   - found + `successful: false` → `payment.failed` (reason `TRANSACTION_FAILED`), close.
   - not found (404) → `payment.pending`, then subscribe via SSE.
2. SSE: `server.payments().cursor('now').stream(...)` filtered by
   `transaction_hash === txHash` (narrowed to `forAccount(sourceAccount)` when
   `options.sourceAccount` is provided).
3. Optional `timeoutMs`: on expiry perform one final direct lookup; resolve to
   `completed`/`failed` accordingly, or `payment.failed` (reason `TIMEOUT`) if
   still absent. Then close.
4. Same reconnect semantics as watchAccount.

Note: Horizon's payment SSE feed only carries successful operations, so
definitive failure for a single transaction is detected via the direct
transaction lookup (step 1 and the timeout re-check), not via SSE.

## Acceptance criteria (from issue, mapped)

- [x] AC-1 Single method call subscription → FR-5
- [x] AC-2 Auto-reconnect on drop → FR-3
- [x] AC-3 All event types documented and typed → FR-2, FR-4
- [x] AC-4 Unit + integration tests: happy path and reconnect → tasks T6–T8

## Out of scope

- WebSocket transport (would require server-side infrastructure).
- Streaming for Soroban RPC events (`core/engine.ts` remains untouched).
- Failed-transaction SSE feed (`include_failed`) — future enhancement.
