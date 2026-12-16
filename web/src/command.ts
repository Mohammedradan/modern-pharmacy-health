import { api } from './dashboard';
import { invalidateSummaryCache } from './summary-cache';

export type Change = {
  path: string;
  method: 'POST' | 'PATCH';
  body: Record<string, unknown>;
  timed?: boolean;
};
// Retain both timestamp and key for explicit retries of the same operation.
export function writer(branchId: string) {
  let last: string | undefined;
  let options: { method: 'POST' | 'PATCH'; body: Record<string, unknown>; idempotencyKey: string };
  return async (change: Change, validate?: (value: unknown) => void) => {
    const signature = JSON.stringify(change);
    if (last !== signature) {
      const idempotencyKey = Array.from(crypto.getRandomValues(new Uint8Array(16)), (v) =>
        v.toString(16).padStart(2, '0'),
      ).join('');
      options = {
        method: change.method,
        idempotencyKey,
        body: {
          ...change.body,
          expectedBranchId: branchId,
          ...(change.timed ? { effectiveAt: new Date().toISOString() } : {}),
        },
      };
      last = signature;
    }
    // Invalidate before sending: a lost response may still mean the server committed the write.
    invalidateSummaryCache();
    const response = await api.request(change.path, options);
    validate?.(response);
    last = undefined;
    return response;
  };
}
