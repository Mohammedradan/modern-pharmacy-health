/**
 * Unified error handling for the web application.
 *
 * Every `catch` block should narrow with `isApiError` and extract display
 * text with `getErrorMessage` — no ad-hoc `instanceof` chains on `unknown`.
 */
import { PlatformApiError } from './api-client';

/** Structural shape of a platform API failure. */
export interface ApiErrorShape {
  message: string;
  status: number;
  code: string;
  details: unknown;
}

/** Narrowing helper for untyped JSON objects. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** True for `PlatformApiError` instances and structurally compatible errors. */
export function isApiError(error: unknown): error is ApiErrorShape {
  if (error instanceof PlatformApiError) return true;
  if (typeof error !== 'object' || error === null) return false;
  return (
    'message' in error &&
    typeof error.message === 'string' &&
    'status' in error &&
    typeof error.status === 'number' &&
    'code' in error &&
    typeof error.code === 'string'
  );
}

/**
 * Safe user-facing message extraction. Only messages written in Arabic — the
 * product's user language — are surfaced; internal or English messages never
 * leak into the UI and the fallback is returned instead.
 */
export function getErrorMessage(error: unknown, fallback: string): string {
  const message = isApiError(error)
    ? error.message
    : error instanceof Error
      ? error.message
      : '';
  return message && /[ء-ي]/.test(message) ? message : fallback;
}
