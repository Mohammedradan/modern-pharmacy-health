// In-memory dashboard summary cache. Never persists customer, order or clinical data.
export const SUMMARY_FRESH_MS = 45_000;
export const SUMMARY_MAX_STALE_MS = 5 * 60_000;

type Entry<T> = { context: string; savedAt: number; data: T };
let activeContext: string | undefined;
let generation = 0;
let readSequence = 0;
let entry: Entry<unknown> | undefined;

export function summaryContextKey(viewerId: string, branchId: string, permissions: readonly string[]) {
  return JSON.stringify([viewerId, branchId, [...permissions].sort()]);
}

export function activateSummaryContext(context: string) {
  if (activeContext !== context) {
    activeContext = context;
    entry = undefined;
    generation += 1;
    readSequence += 1;
  }
  return generation;
}

export function currentSummaryGeneration() {
  return generation;
}

export function beginSummaryRead() {
  readSequence += 1;
  return readSequence;
}

export function isLatestSummaryRead(sequence: number) {
  return sequence === readSequence;
}

export function readSummary<T>(context: string, now = Date.now()): { data: T; stale: boolean } | undefined {
  if (activeContext !== context || !entry || entry.context !== context) return undefined;
  const age = now - entry.savedAt;
  if (age < 0 || age >= SUMMARY_MAX_STALE_MS) {
    entry = undefined;
    return undefined;
  }
  return { data: entry.data as T, stale: age >= SUMMARY_FRESH_MS };
}

export function writeSummary<T>(context: string, expectedGeneration: number, data: T, now = Date.now()) {
  if (activeContext !== context || generation !== expectedGeneration) return false;
  entry = { context, savedAt: now, data };
  return true;
}

// Mutating commands invalidate before dispatch, including requests with uncertain outcomes.
export function invalidateSummaryCache() {
  entry = undefined;
  generation += 1;
  readSequence += 1;
}

export function clearSummaryCache() {
  activeContext = undefined;
  entry = undefined;
  generation += 1;
  readSequence += 1;
}

const INVALIDATION_KEY = 'pharmacy.platform.cache.invalidate';
if (typeof window !== 'undefined') {
  // A write happened here or in another tab. Listeners refresh in the background;
  // only a verified branch or permission change may rebuild the page.
  const refreshWorkspace = () => {
    invalidateSummaryCache();
    window.dispatchEvent(new Event('pharmacy:summary-context-changed'));
  };
  window.addEventListener('pharmacy:platform-mutated', refreshWorkspace);
  window.addEventListener('storage', (event) => {
    if (event.key === INVALIDATION_KEY) refreshWorkspace();
  });
}
