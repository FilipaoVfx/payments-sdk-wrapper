/**
 * Type definitions for real-time payment status streaming (issue #105).
 *
 * @module streams/types
 */
import { Horizon } from '@stellar/stellar-sdk';
import { PaymentSDKError } from '../errors';

/** Union of Horizon operation records that the payments endpoint can emit. */
export type PaymentOperationRecord =
  | Horizon.ServerApi.PaymentOperationRecord
  | Horizon.ServerApi.CreateAccountOperationRecord
  | Horizon.ServerApi.AccountMergeOperationRecord
  | Horizon.ServerApi.PathPaymentOperationRecord
  | Horizon.ServerApi.PathPaymentStrictSendOperationRecord
  | Horizon.ServerApi.InvokeHostFunctionOperationRecord;

/** Machine-readable reasons attached to `payment.failed` events. */
export enum PaymentFailureReason {
  /** The transaction was included in a ledger but did not succeed. */
  TRANSACTION_FAILED = 'TRANSACTION_FAILED',
  /** Reconnect attempts were exhausted without recovering the stream. */
  RECONNECT_EXHAUSTED = 'RECONNECT_EXHAUSTED',
  /** `timeoutMs` elapsed and the transaction was still not found. */
  TIMEOUT = 'TIMEOUT',
}

/** Reasons attached to `stream.closed` events. */
export enum StreamCloseReason {
  /** `close()` was called by the consumer. */
  CLOSED_BY_CONSUMER = 'CLOSED_BY_CONSUMER',
  /** The watched payment reached a terminal state. */
  RESOLVED = 'RESOLVED',
  /** Reconnect attempts were exhausted. */
  RECONNECT_EXHAUSTED = 'RECONNECT_EXHAUSTED',
}

/** Emitted once when a subscription is established or a tx is not yet on-ledger. */
export interface PaymentPendingEvent {
  /** Transaction hash being watched, when in transaction mode. */
  transactionHash?: string;
  /** Account being watched, when in account mode. */
  account?: string;
}

/** Emitted for every successful payment observed on the stream. */
export interface PaymentCompletedEvent {
  transactionHash: string;
  /** Raw Horizon operation record (absent when resolved via direct tx lookup). */
  record?: PaymentOperationRecord;
}

/** Emitted when a watched payment definitively fails or the stream gives up. */
export interface PaymentFailedEvent {
  reason: PaymentFailureReason;
  transactionHash?: string;
  error?: PaymentSDKError;
}

/** Emitted before each reconnect attempt. */
export interface StreamReconnectingEvent {
  attempt: number;
  maxRetries: number;
  delayMs: number;
}

/** Emitted on a (non-terminal) connection error. */
export interface StreamErrorEvent {
  error: PaymentSDKError;
}

/** Emitted exactly once when the stream shuts down. */
export interface StreamClosedEvent {
  reason: StreamCloseReason;
}

/** Map of event name to payload type. Drives the typed EventEmitter overloads. */
export interface PaymentStreamEventMap {
  'payment.pending': PaymentPendingEvent;
  'payment.completed': PaymentCompletedEvent;
  'payment.failed': PaymentFailedEvent;
  'stream.reconnecting': StreamReconnectingEvent;
  'stream.error': StreamErrorEvent;
  'stream.closed': StreamClosedEvent;
}

export type PaymentStreamEvent = keyof PaymentStreamEventMap;

/** Back-off and lifecycle options shared by both watch modes. */
export interface PaymentStreamOptions {
  /** First reconnect delay in ms. Default 1000. */
  initialDelayMs?: number;
  /** Upper bound for the exponential back-off delay in ms. Default 30000. */
  maxDelayMs?: number;
  /** Reconnect attempts before giving up. Default 10. */
  maxRetries?: number;
}

/** Options for `watchPayment`. */
export interface WatchPaymentOptions extends PaymentStreamOptions {
  /**
   * Narrows the SSE feed to `payments().forAccount(sourceAccount)`.
   * Without it the global payments feed is filtered client-side.
   */
  sourceAccount?: string;
  /**
   * When set, a final direct transaction lookup runs after this many ms and
   * the stream resolves to completed/failed/TIMEOUT.
   */
  timeoutMs?: number;
}

/** Options for `watchAccount`. */
export type WatchAccountOptions = PaymentStreamOptions;
