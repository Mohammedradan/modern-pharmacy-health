/**
 * Precise types for the untyped `platform-api.js` browser client.
 * The JavaScript implementation stays the single runtime source; this
 * declaration closes the `any` boundary for every TypeScript importer.
 */

export interface PlatformApiErrorOptions {
  status?: number | undefined;
  code?: string | undefined;
  details?: unknown;
  cause?: unknown;
}

export declare class PlatformApiError extends Error {
  readonly name: 'PlatformApiError';
  readonly status: number;
  readonly code: string;
  readonly details: unknown;
  readonly cause: unknown;
  constructor(message: string, options?: PlatformApiErrorOptions);
}

export interface PlatformRequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE' | undefined;
  /** JSON request body. Use `rawBody` for binary uploads. */
  body?: object | undefined;
  rawBody?: Blob | ArrayBuffer | ArrayBufferView | undefined;
  contentType?: 'image/jpeg' | 'image/png' | undefined;
  responseType?: 'json' | 'blob' | undefined;
  idempotencyKey?: string | undefined;
  signal?: AbortSignal | undefined;
  expectedViewer?: string | undefined;
  expectedBranch?: string | undefined;
}

export interface PlatformApi {
  /**
   * Sends one request to `/api/v1`. Resolves to the parsed JSON payload,
   * to `null` for 204 responses, or to a `Blob` when `responseType: 'blob'`.
   */
  request(path: string, options?: PlatformRequestOptions): Promise<unknown>;
  session(): Promise<unknown>;
  login(identifier: string, password: string): Promise<unknown>;
  refresh(): Promise<unknown>;
  logout(): Promise<unknown>;
}

export interface PlatformApiOptions {
  fetchImpl?: typeof fetch | undefined;
  cookieReader?: (() => string) | undefined;
  basePath?: string | undefined;
  onUnauthorized?: (() => void) | undefined;
}

export declare function createPlatformApi(options?: PlatformApiOptions): PlatformApi;

export declare function readPlatformCsrfCookie(cookieString: string | null | undefined): string | null;
