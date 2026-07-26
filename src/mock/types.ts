/**
 * Type definitions for the mock Horizon/RPC server.
 *
 * @module mock/types
 */

/** Configuration for a single mocked endpoint response. */
export interface MockResponseConfig {
  /** HTTP status code to return. */
  status: number;
  /** JSON body to return. */
  body: Record<string, unknown>;
  /** Optional artificial latency in milliseconds. */
  delay?: number;
}

/** Per-endpoint response overrides, keyed by the first path segment (e.g. "accounts"). */
export type MockResponseOverrides = Record<string, MockResponseConfig>;

/** Configuration for the mock server instance. */
export interface MockServerConfig {
  /** Port to listen on. Defaults to 0 (ephemeral). */
  port?: number;
  /** URL path prefix, e.g. "/". */
  prefix?: string;
  /** Log each request to the console. */
  verbose?: boolean;
  /** Initial response overrides applied on top of the defaults. */
  responses?: MockResponseOverrides;
}
