import type { Summary } from './dashboard';

const freshForMs = 45_000;
const staleForMs = 5 * 60_000;
const maxEntries = 40;
const invalidationKey = 'pharmacy.platform.cache.invalidate';
type CachedSummary = Omit<Summary, 'recentOrders'>;
type Entry = { data: CachedSummary; savedAt: number };
const entries = new Map<string, Entry>();
let revision = 0;

export function permissionScopeKey(permissions: string[] = [], pages: string[] = []) {
  return [...permissions].sort().join('\0') + '\u0001' + [...pages].sort().join('\0');
}
function key(viewerId: string, branchId: string, permissions: string[], pages: string[]) {
  return JSON.stringify([viewerId, branchId, permissionScopeKey(permissions, pages)]);
}
export function readDashboardSummaryCache(viewerId: string, branchId: string, permissions: string[], pages: string[]) {
  const id = key(viewerId, branchId, permissions, pages);
  const entry = entries.get(id);
  if (!entry) return undefined;
  const ageMs = Date.now() - entry.savedAt;
  if (ageMs < 0 || ageMs > staleForMs) {
    entries.delete(id);
    return undefined;
  }
  return { data: entry.data as Summary, ageMs, fresh: ageMs <= freshForMs };
}
export function writeDashboardSummaryCache(viewerId: string, branchId: string, permissions: string[], pages: string[], data: Summary) {
  const safe = { ...data };
  delete safe.recentOrders;
  const id = key(viewerId, branchId, permissions, pages);
  entries.delete(id);
  entries.set(id, { data: safe, savedAt: Date.now() });
  while (entries.size > maxEntries) {
    const oldest = entries.keys().next().value;
    if (oldest === undefined) break;
    entries.delete(oldest);
  }
}
export function clearDashboardSummaryCache() {
  entries.clear();
  revision += 1;
}
export function dashboardSummaryCacheRevision() {
  return revision;
}
export function dashboardSummaryCacheIsCurrent(value: number) {
  return revision === value;
}

if (typeof window !== 'undefined') {
  window.addEventListener('pharmacy:platform-mutated', clearDashboardSummaryCache);
  window.addEventListener('storage', (event) => {
    if (event.key === invalidationKey) clearDashboardSummaryCache();
  });
}
