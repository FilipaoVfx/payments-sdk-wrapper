// Entry point for payments-sdk-wrapper
// Exports the public API of the SDK

export { OpenPaymentsClient } from './client';
export type { OpenPaymentsClientOptions } from './client';
export { PaymentsResource } from './resources/payments';
export {
  AccountNotFoundError,
  ErrorCode,
  InsufficientFundsError,
  mapStellarError,
  NetworkError,
  PaymentSDKError,
  TransactionFailedError,
  ValidationError,
} from './errors';
export type { TransactionResultCodes } from './errors';
export { WebhookListener } from './webhooks/webhook-listener';
export { PluginRegistry } from './plugins/registry';
export type { PaymentPlugin, PluginContext } from './plugins/types';
export type { PaymentRequest, PaymentResponse, BatchPaymentResponse } from './types';
export type { WebhookListenerConfig, PaymentWebhookPayload } from './webhooks/webhook-listener';
export { PaymentStream } from './streams/payment-stream';
export { PaymentFailureReason, StreamCloseReason } from './streams/types';
export type {
  PaymentStreamEvent,
  PaymentStreamEventMap,
  PaymentStreamOptions,
  PaymentPendingEvent,
  PaymentCompletedEvent,
  PaymentFailedEvent,
  StreamReconnectingEvent,
  StreamErrorEvent,
  StreamClosedEvent,
  WatchAccountOptions,
  WatchPaymentOptions,
  PaymentOperationRecord,
} from './streams/types';
