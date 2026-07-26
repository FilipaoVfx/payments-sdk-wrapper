# Tasks: issue #105

- [x] T1 `src/streams/types.ts` — event map, payloads, options, reason codes
- [x] T2 `src/streams/payment-stream.ts` — PaymentStream (typed emitter, SSE lifecycle, back-off)
- [x] T3 `PaymentsResource.watchAccount()` factory
- [x] T4 `PaymentsResource.watchPayment()` factory (lookup + SSE + timeout)
- [x] T5 exports in `src/index.ts`
- [x] T6 unit tests: happy paths (account + transaction modes)
- [x] T7 unit tests: reconnect/back-off/cursor resumption
- [x] T8 unit tests: close() idempotence + timeout resolution
- [x] T9 `tsc --noEmit` green, full jest green (pre-existing broken suites excluded)
- [x] T10 docs: README section with usage example
