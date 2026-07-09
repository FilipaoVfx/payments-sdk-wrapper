import { Horizon, NotFoundError } from '@stellar/stellar-sdk';
import { PaymentStream } from '../../src/streams/payment-stream';
import {
  PaymentCompletedEvent,
  PaymentFailedEvent,
  PaymentFailureReason,
  StreamClosedEvent,
  StreamCloseReason,
  StreamReconnectingEvent,
} from '../../src/streams/types';

const ACCOUNT = 'GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ';
const TX_HASH = 'abc123def456';

/** Captured stream callbacks so tests can drive SSE messages/errors manually. */
interface CapturedStream {
  onmessage?: (record: unknown) => void;
  onerror?: (err: unknown) => void;
}

interface MockServerHandle {
  server: Horizon.Server;
  captured: CapturedStream;
  closeFn: jest.Mock;
  streamFn: jest.Mock;
  forAccountFn: jest.Mock;
  cursorFn: jest.Mock;
  transactionCallFn: jest.Mock;
}

function createMockServer(): MockServerHandle {
  const captured: CapturedStream = {};
  const closeFn = jest.fn();
  const streamFn = jest.fn((opts: CapturedStream) => {
    captured.onmessage = opts.onmessage;
    captured.onerror = opts.onerror;
    return closeFn;
  });

  const builder: Record<string, jest.Mock> = {};
  builder.forAccount = jest.fn(() => builder);
  builder.cursor = jest.fn(() => builder);
  builder.stream = streamFn;

  const transactionCallFn = jest.fn();
  const txBuilder = {
    transaction: jest.fn(() => ({ call: transactionCallFn })),
  };

  const server = {
    payments: jest.fn(() => builder),
    transactions: jest.fn(() => txBuilder),
  } as unknown as Horizon.Server;

  return {
    server,
    captured,
    closeFn,
    streamFn,
    forAccountFn: builder.forAccount,
    cursorFn: builder.cursor,
    transactionCallFn,
  };
}

function makeRecord(overrides: Partial<{ transaction_hash: string; paging_token: string }> = {}) {
  return {
    transaction_hash: overrides.transaction_hash ?? TX_HASH,
    paging_token: overrides.paging_token ?? '12345',
    type: 'payment',
  };
}

/** Let the deferred setImmediate(start) inside the factories run. */
function flushStart(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

describe('PaymentStream — account mode', () => {
  it('emits payment.pending on subscribe and payment.completed per record', async () => {
    const mock = createMockServer();
    const stream = PaymentStream.forAccount(mock.server, ACCOUNT);

    const pending: unknown[] = [];
    const completed: PaymentCompletedEvent[] = [];
    stream.on('payment.pending', (ev) => pending.push(ev));
    stream.on('payment.completed', (ev) => completed.push(ev));

    await flushStart();

    expect(pending).toEqual([{ account: ACCOUNT }]);
    expect(mock.forAccountFn).toHaveBeenCalledWith(ACCOUNT);
    expect(mock.cursorFn).toHaveBeenCalledWith('now');

    mock.captured.onmessage!(makeRecord());
    mock.captured.onmessage!(makeRecord({ transaction_hash: 'other-tx', paging_token: '67890' }));

    expect(completed).toHaveLength(2);
    expect(completed[0].transactionHash).toBe(TX_HASH);
    expect(completed[1].transactionHash).toBe('other-tx');

    stream.close();
  });

  it('close() tears down the connection exactly once (idempotent)', async () => {
    const mock = createMockServer();
    const stream = PaymentStream.forAccount(mock.server, ACCOUNT);
    await flushStart();

    const closedEvents: StreamClosedEvent[] = [];
    stream.on('stream.closed', (ev) => closedEvents.push(ev));

    stream.close();
    stream.close();

    expect(mock.closeFn).toHaveBeenCalledTimes(1);
    expect(closedEvents).toEqual([{ reason: StreamCloseReason.CLOSED_BY_CONSUMER }]);
    expect(stream.isClosed).toBe(true);
  });

  it('ignores records that arrive after close()', async () => {
    const mock = createMockServer();
    const stream = PaymentStream.forAccount(mock.server, ACCOUNT);
    await flushStart();

    const completed: PaymentCompletedEvent[] = [];
    stream.on('payment.completed', (ev) => completed.push(ev));

    stream.close();
    mock.captured.onmessage!(makeRecord());

    expect(completed).toHaveLength(0);
  });
});

describe('PaymentStream — reconnect and back-off', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  async function flushStartFake(): Promise<void> {
    await Promise.resolve();
    jest.advanceTimersByTime(0);
    await Promise.resolve();
  }

  it('reconnects with exponential back-off and resumes from last cursor', async () => {
    const mock = createMockServer();
    const stream = PaymentStream.forAccount(mock.server, ACCOUNT, {
      initialDelayMs: 100,
      maxRetries: 3,
    });
    await flushStartFake();

    const reconnecting: StreamReconnectingEvent[] = [];
    stream.on('stream.reconnecting', (ev) => reconnecting.push(ev));
    stream.on('stream.error', () => undefined);

    // Establish a cursor, then drop the connection.
    mock.captured.onmessage!(makeRecord({ paging_token: 'cursor-1' }));
    mock.captured.onerror!(new Error('connection dropped'));

    expect(reconnecting).toEqual([{ attempt: 1, maxRetries: 3, delayMs: 100 }]);
    expect(mock.streamFn).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(100);
    expect(mock.streamFn).toHaveBeenCalledTimes(2);
    // Resumed from the last seen paging_token, not 'now'.
    expect(mock.cursorFn).toHaveBeenLastCalledWith('cursor-1');

    // Second consecutive failure doubles the delay.
    mock.captured.onerror!(new Error('still down'));
    expect(reconnecting[1]).toEqual({ attempt: 2, maxRetries: 3, delayMs: 200 });

    stream.close();
  });

  it('emits payment.failed and closes after maxRetries is exhausted', async () => {
    const mock = createMockServer();
    const stream = PaymentStream.forAccount(mock.server, ACCOUNT, {
      initialDelayMs: 10,
      maxRetries: 2,
    });
    await flushStartFake();

    const failed: PaymentFailedEvent[] = [];
    const closed: StreamClosedEvent[] = [];
    stream.on('payment.failed', (ev) => failed.push(ev));
    stream.on('stream.closed', (ev) => closed.push(ev));
    stream.on('stream.error', () => undefined);
    stream.on('stream.reconnecting', () => undefined);

    mock.captured.onerror!(new Error('drop 1'));
    jest.advanceTimersByTime(10);
    mock.captured.onerror!(new Error('drop 2'));
    jest.advanceTimersByTime(20);
    mock.captured.onerror!(new Error('drop 3')); // retryCount (2) >= maxRetries (2)

    expect(failed).toEqual([
      { reason: PaymentFailureReason.RECONNECT_EXHAUSTED, transactionHash: undefined },
    ]);
    expect(closed).toEqual([{ reason: StreamCloseReason.RECONNECT_EXHAUSTED }]);
  });

  it('a successful record resets the retry counter', async () => {
    const mock = createMockServer();
    const stream = PaymentStream.forAccount(mock.server, ACCOUNT, {
      initialDelayMs: 100,
      maxRetries: 3,
    });
    await flushStartFake();

    const reconnecting: StreamReconnectingEvent[] = [];
    stream.on('stream.reconnecting', (ev) => reconnecting.push(ev));
    stream.on('stream.error', () => undefined);
    stream.on('payment.completed', () => undefined);

    mock.captured.onerror!(new Error('drop'));
    jest.advanceTimersByTime(100);
    mock.captured.onmessage!(makeRecord()); // recovery resets retryCount
    mock.captured.onerror!(new Error('drop again'));

    // Back to attempt 1 with the initial delay, not attempt 2.
    expect(reconnecting[1]).toEqual({ attempt: 1, maxRetries: 3, delayMs: 100 });

    stream.close();
  });
});

describe('PaymentStream — transaction mode', () => {
  it('resolves immediately when the transaction is already successful', async () => {
    const mock = createMockServer();
    mock.transactionCallFn.mockResolvedValue({ successful: true, hash: TX_HASH });

    const stream = PaymentStream.forTransaction(mock.server, TX_HASH);
    const completed: PaymentCompletedEvent[] = [];
    const closed: StreamClosedEvent[] = [];
    stream.on('payment.completed', (ev) => completed.push(ev));
    stream.on('stream.closed', (ev) => closed.push(ev));

    await flushStart();

    expect(completed).toEqual([{ transactionHash: TX_HASH }]);
    expect(closed).toEqual([{ reason: StreamCloseReason.RESOLVED }]);
    expect(mock.streamFn).not.toHaveBeenCalled();
  });

  it('emits payment.failed when the transaction is on-ledger but failed', async () => {
    const mock = createMockServer();
    mock.transactionCallFn.mockResolvedValue({ successful: false, hash: TX_HASH });

    const stream = PaymentStream.forTransaction(mock.server, TX_HASH);
    const failed: PaymentFailedEvent[] = [];
    stream.on('payment.failed', (ev) => failed.push(ev));

    await flushStart();

    expect(failed).toEqual([
      { reason: PaymentFailureReason.TRANSACTION_FAILED, transactionHash: TX_HASH },
    ]);
    expect(stream.isClosed).toBe(true);
  });

  it('falls back to SSE when the transaction is not found, then resolves on match', async () => {
    const mock = createMockServer();
    mock.transactionCallFn.mockRejectedValue(new NotFoundError('not found', undefined as never));

    const stream = PaymentStream.forTransaction(mock.server, TX_HASH, {
      sourceAccount: ACCOUNT,
    });
    const pending: unknown[] = [];
    const completed: PaymentCompletedEvent[] = [];
    stream.on('payment.pending', (ev) => pending.push(ev));
    stream.on('payment.completed', (ev) => completed.push(ev));

    await flushStart();

    expect(pending).toEqual([{ transactionHash: TX_HASH }]);
    expect(mock.forAccountFn).toHaveBeenCalledWith(ACCOUNT);
    expect(mock.streamFn).toHaveBeenCalledTimes(1);

    // A payment for a different tx is ignored.
    mock.captured.onmessage!(makeRecord({ transaction_hash: 'other-tx' }));
    expect(completed).toHaveLength(0);
    expect(stream.isClosed).toBe(false);

    // The watched tx arrives: completed + auto-close.
    mock.captured.onmessage!(makeRecord());
    expect(completed).toHaveLength(1);
    expect(completed[0].transactionHash).toBe(TX_HASH);
    expect(stream.isClosed).toBe(true);
  });

  it('timeoutMs: final lookup resolves TIMEOUT when the tx never lands', async () => {
    jest.useFakeTimers();
    try {
      const mock = createMockServer();
      mock.transactionCallFn.mockRejectedValue(new NotFoundError('not found', undefined as never));

      const stream = PaymentStream.forTransaction(mock.server, TX_HASH, { timeoutMs: 5_000 });
      const failed: PaymentFailedEvent[] = [];
      stream.on('payment.failed', (ev) => failed.push(ev));

      // flush deferred start with fake timers
      jest.advanceTimersByTime(0);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();

      jest.advanceTimersByTime(5_000);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();

      expect(failed).toEqual([
        { reason: PaymentFailureReason.TIMEOUT, transactionHash: TX_HASH },
      ]);
      expect(stream.isClosed).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  it('timeoutMs: final lookup resolves completed when the tx landed meanwhile', async () => {
    jest.useFakeTimers();
    try {
      const mock = createMockServer();
      mock.transactionCallFn
        .mockRejectedValueOnce(new NotFoundError('not found', undefined as never))
        .mockResolvedValueOnce({ successful: true, hash: TX_HASH });

      const stream = PaymentStream.forTransaction(mock.server, TX_HASH, { timeoutMs: 5_000 });
      const completed: PaymentCompletedEvent[] = [];
      stream.on('payment.completed', (ev) => completed.push(ev));

      jest.advanceTimersByTime(0);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();

      jest.advanceTimersByTime(5_000);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();

      expect(completed).toEqual([{ transactionHash: TX_HASH }]);
      expect(stream.isClosed).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });
});
