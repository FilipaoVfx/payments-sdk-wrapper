/**
 * Real-time payment status streaming over Horizon's native SSE feed
 * (issue #105).
 *
 * A `PaymentStream` is a typed EventEmitter that wraps the SSE lifecycle:
 * connection, message dispatch, error normalization, auto-reconnect with
 * exponential back-off, and cursor resumption so no events are lost across
 * reconnects.
 *
 * Consumers obtain instances through `client.payments.watchAccount()` or
 * `client.payments.watchPayment()` — a single method call per the issue's
 * acceptance criteria.
 *
 * @module streams/payment-stream
 */
import { EventEmitter } from 'events';
import { Horizon, NotFoundError } from '@stellar/stellar-sdk';
import { mapStellarError } from '../errors';
import {
  PaymentFailureReason,
  PaymentOperationRecord,
  PaymentStreamEvent,
  PaymentStreamEventMap,
  PaymentStreamOptions,
  StreamCloseReason,
  WatchPaymentOptions,
} from './types';

const DEFAULT_OPTIONS: Required<PaymentStreamOptions> = {
  initialDelayMs: 1_000,
  maxDelayMs: 30_000,
  maxRetries: 10,
};

/** Internal discriminator for the two watch modes. */
type StreamMode =
  | { kind: 'account'; account: string }
  | { kind: 'transaction'; transactionHash: string; sourceAccount?: string; timeoutMs?: number };

export class PaymentStream extends EventEmitter {
  private readonly options: Required<PaymentStreamOptions>;
  private closeFn: (() => void) | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private timeoutTimer: ReturnType<typeof setTimeout> | null = null;
  private lastCursor: string | null = null;
  private retryCount = 0;
  private closed = false;

  private constructor(
    private readonly server: Horizon.Server,
    private readonly mode: StreamMode,
    options: PaymentStreamOptions = {},
  ) {
    super();
    this.options = { ...DEFAULT_OPTIONS, ...options };
  }

  // ── typed EventEmitter surface ─────────────────────────────────────────────

  on<E extends PaymentStreamEvent>(
    event: E,
    listener: (payload: PaymentStreamEventMap[E]) => void,
  ): this {
    return super.on(event, listener);
  }

  once<E extends PaymentStreamEvent>(
    event: E,
    listener: (payload: PaymentStreamEventMap[E]) => void,
  ): this {
    return super.once(event, listener);
  }

  off<E extends PaymentStreamEvent>(
    event: E,
    listener: (payload: PaymentStreamEventMap[E]) => void,
  ): this {
    return super.off(event, listener);
  }

  emit<E extends PaymentStreamEvent>(event: E, payload: PaymentStreamEventMap[E]): boolean {
    return super.emit(event, payload);
  }

  // ── factories (used by PaymentsResource) ───────────────────────────────────

  /** Watch every payment involving `account`. Runs until `close()`. */
  static forAccount(
    server: Horizon.Server,
    account: string,
    options: PaymentStreamOptions = {},
  ): PaymentStream {
    const stream = new PaymentStream(server, { kind: 'account', account }, options);
    // Defer so consumers can attach listeners before the first event fires.
    setImmediate(() => stream.start());
    return stream;
  }

  /** Watch a single transaction until it reaches a terminal state. */
  static forTransaction(
    server: Horizon.Server,
    transactionHash: string,
    options: WatchPaymentOptions = {},
  ): PaymentStream {
    const stream = new PaymentStream(
      server,
      {
        kind: 'transaction',
        transactionHash,
        sourceAccount: options.sourceAccount,
        timeoutMs: options.timeoutMs,
      },
      options,
    );
    setImmediate(() => stream.start());
    return stream;
  }

  // ── lifecycle ──────────────────────────────────────────────────────────────

  /** Tear down the SSE connection and all timers. Idempotent. */
  close(reason: StreamCloseReason = StreamCloseReason.CLOSED_BY_CONSUMER): void {
    if (this.closed) return;
    this.closed = true;
    this.disconnect();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.timeoutTimer) {
      clearTimeout(this.timeoutTimer);
      this.timeoutTimer = null;
    }
    this.emit('stream.closed', { reason });
  }

  get isClosed(): boolean {
    return this.closed;
  }

  private async start(): Promise<void> {
    if (this.closed) return;

    if (this.mode.kind === 'transaction') {
      const resolved = await this.checkTransaction();
      if (resolved || this.closed) return;
      this.emit('payment.pending', { transactionHash: this.mode.transactionHash });
      this.armTimeout();
    } else {
      this.emit('payment.pending', { account: this.mode.account });
    }

    this.connect();
  }

  /**
   * Direct transaction lookup. Returns true when the watch resolved to a
   * terminal state (stream closed). Horizon's payments SSE feed only carries
   * successful operations, so failure is only detectable here.
   */
  private async checkTransaction(): Promise<boolean> {
    if (this.mode.kind !== 'transaction') return false;
    const hash = this.mode.transactionHash;
    try {
      const tx = await this.server.transactions().transaction(hash).call();
      if (tx.successful) {
        this.emit('payment.completed', { transactionHash: hash });
      } else {
        this.emit('payment.failed', {
          reason: PaymentFailureReason.TRANSACTION_FAILED,
          transactionHash: hash,
        });
      }
      this.close(StreamCloseReason.RESOLVED);
      return true;
    } catch (err) {
      if (err instanceof NotFoundError) {
        return false; // not on-ledger yet — fall through to SSE
      }
      // Transient lookup failure: surface it, still try the SSE feed.
      this.emit('stream.error', { error: mapStellarError(err) });
      return false;
    }
  }

  private connect(): void {
    if (this.closed) return;

    let builder = this.server.payments();
    if (this.mode.kind === 'account') {
      builder = builder.forAccount(this.mode.account);
    } else if (this.mode.sourceAccount) {
      builder = builder.forAccount(this.mode.sourceAccount);
    }
    builder = builder.cursor(this.lastCursor ?? 'now');

    this.closeFn = builder.stream({
      onmessage: (record) => this.handleRecord(record as PaymentOperationRecord),
      onerror: (err) => this.handleError(err),
    });
  }

  private handleRecord(record: PaymentOperationRecord): void {
    if (this.closed) return;
    this.retryCount = 0;
    this.lastCursor = record.paging_token;

    if (this.mode.kind === 'transaction') {
      if (record.transaction_hash !== this.mode.transactionHash) return;
      this.emit('payment.completed', {
        transactionHash: record.transaction_hash,
        record,
      });
      this.close(StreamCloseReason.RESOLVED);
      return;
    }

    this.emit('payment.completed', {
      transactionHash: record.transaction_hash,
      record,
    });
  }

  private handleError(err: unknown): void {
    if (this.closed) return;
    this.emit('stream.error', { error: mapStellarError(err) });
    this.disconnect();

    if (this.retryCount >= this.options.maxRetries) {
      this.emit('payment.failed', {
        reason: PaymentFailureReason.RECONNECT_EXHAUSTED,
        transactionHash: this.mode.kind === 'transaction' ? this.mode.transactionHash : undefined,
      });
      this.close(StreamCloseReason.RECONNECT_EXHAUSTED);
      return;
    }

    this.retryCount++;
    const delayMs = Math.min(
      this.options.initialDelayMs * Math.pow(2, this.retryCount - 1),
      this.options.maxDelayMs,
    );
    this.emit('stream.reconnecting', {
      attempt: this.retryCount,
      maxRetries: this.options.maxRetries,
      delayMs,
    });
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delayMs);
  }

  /** Arm the optional watchPayment timeout (final direct lookup on expiry). */
  private armTimeout(): void {
    if (this.mode.kind !== 'transaction' || !this.mode.timeoutMs) return;
    const hash = this.mode.transactionHash;
    this.timeoutTimer = setTimeout(async () => {
      this.timeoutTimer = null;
      if (this.closed) return;
      const resolved = await this.checkTransaction();
      if (resolved || this.closed) return;
      this.emit('payment.failed', {
        reason: PaymentFailureReason.TIMEOUT,
        transactionHash: hash,
      });
      this.close(StreamCloseReason.RESOLVED);
    }, this.mode.timeoutMs);
  }

  private disconnect(): void {
    if (this.closeFn) {
      try {
        this.closeFn();
      } catch {
        // best-effort teardown; the underlying EventSource may already be dead
      }
      this.closeFn = null;
    }
  }
}
