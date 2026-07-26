# Plan: PaymentStream implementation

## Module layout

```
src/streams/
  types.ts            event map, payloads, options, reason codes
  payment-stream.ts   PaymentStream class (typed EventEmitter + SSE lifecycle)
src/resources/payments.ts   + watchAccount() / watchPayment() factory methods
src/index.ts                + public exports
tests/unit/payment-stream.test.ts
```

## Design

### Typed EventEmitter

Node's `EventEmitter` wrapped with a generic event-map interface:

```ts
interface PaymentStreamEventMap {
  'payment.pending':    PaymentPendingEvent;
  'payment.completed':  PaymentCompletedEvent;
  'payment.failed':     PaymentFailedEvent;
  'stream.reconnecting': StreamReconnectingEvent;
  'stream.error':       StreamErrorEvent;
  'stream.closed':      StreamClosedEvent;
}
```

`on/once/off/emit` overridden with mapped signatures. No runtime cost.

### SSE plumbing

`@stellar/stellar-sdk` `CallBuilder.stream({ onmessage, onerror })` returns a
`close` function. `PaymentStream` owns:

- `closeFn` — current SSE connection closer
- `lastCursor` — updated from each record's `paging_token`
- `retryCount` / reconnect timer — exponential back-off:
  `delay = min(initialDelayMs * 2^(retryCount-1), maxDelayMs)`

The stellar-sdk stream has its own internal retry; we set its `reconnectTimeout`
high and drive reconnection ourselves so back-off is configurable and cursor
resumption is explicit (mirrors `core/engine.ts` back-off pattern).

### Mode strategy

One class, two internal modes (`account` | `transaction`) selected by the
factory method. Shared: connection lifecycle, reconnect, event emission.
Mode-specific: call builder construction + record filtering + terminal
conditions (transaction mode closes after resolution; account mode runs until
`close()`).

### Error normalization

All errors surfaced through `mapStellarError()` → `PaymentSDKError` subclasses,
consistent with the rest of the SDK.

## Testing strategy

Unit tests mock `client.server.payments()` / `.transactions()` chains
(pattern already used by `tests/unit/payments-resource.test.ts`) and capture
the `onmessage`/`onerror` callbacks to drive scenarios:

1. account happy path: message → `payment.completed` with payload
2. watchPayment: immediate lookup success/failure/404 branches
3. reconnect: `onerror` → `stream.reconnecting` (fake timers), cursor resumed
4. back-off exhaustion → `payment.failed` + `stream.closed`
5. `close()` idempotence, timers cancelled
6. `timeoutMs` final-lookup resolution

No live network. Integration with MockServer skipped: MockServer speaks plain
JSON, not SSE — noted in spec as future work.
