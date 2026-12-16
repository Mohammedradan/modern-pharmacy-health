import { useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { api, type Workspace } from '../dashboard';
import { list } from '../catalog/model';
import { readQueue } from '../dispatch/model';
import { customerList } from '../directory/model';
import { isApiError } from '../lib/errors';
import { Icon } from '../ui/controls';

type Result = { path: string; title: string; detail: string; icon: string; term?: string };
type Results = { items: Result[]; incomplete: boolean };
export async function searchRecords(query: string, workspace: Workspace): Promise<Results> {
  const branch = workspace.activeBranchId;
  const term = query.trim().slice(0, 128);
  if (!branch || term.length < 2) return { items: [], incomplete: false };
  const permitted = (path: string) => workspace.pages.some((page) => page.path === path);
  const jobs: Promise<Result[]>[] = [];
  if (permitted('/app/catalog')) {
    jobs.push((async () => {
      const response = list.parse(await api.request('/catalog/products?' + new URLSearchParams({ search: term, limit: '5' })));
      if (response.branchId !== branch) throw new Error('Branch changed');
      return response.products.map((product) => ({ path: '/app/catalog', title: product.name, detail: product.genericName || product.sku, icon: 'pill', term: product.name }));
    })());
    if (/^[A-Za-z0-9_-]{4,128}$/.test(term)) jobs.push((async () => {
      try {
        const result = z.object({ barcode: z.object({ product: z.object({ name: z.string(), sku: z.string() }) }) }).parse(await api.request('/catalog/barcodes/' + encodeURIComponent(term)));
        return [{ path: '/app/catalog', title: result.barcode.product.name, detail: 'باركود · ' + result.barcode.product.sku, icon: 'pill', term: result.barcode.product.name }];
      } catch (error) {
        if (isApiError(error) && (error.status === 404 || error.status === 400)) return [];
        throw error;
      }
    })());
  }
  if (permitted('/app/orders')) jobs.push((async () => {
    const queue = await readQueue(branch, false, { search: term, status: '', method: '', page: 1 });
    return queue.rows.slice(0, 5).map((row) => ({ path: '/app/orders', title: row.orderNumber, detail: 'طلب', icon: 'orders', term: row.orderNumber }));
  })());
  if (permitted('/app/customers')) jobs.push((async () => {
    const response = await customerList(branch, term, '', '', 5);
    return response.customers.map((customer) => ({ path: '/app/customers', title: customer.displayName, detail: 'حساب عميل', icon: 'customers', term: customer.displayName }));
  })());
  const settled = await Promise.allSettled(jobs);
  const seen = new Set<string>();
  const items = settled.flatMap((result) => result.status === 'fulfilled' ? result.value : []).filter((result) => {
    const key = result.path + '\0' + result.title;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { items, incomplete: settled.some((result) => result.status === 'rejected') };
}

export function OmniSearch({ workspace, enabled }: { workspace: Workspace; enabled: boolean }) {
  const [query, setQuery] = useState('');
  const permissionScope = [...(workspace.permissions ?? [])].sort().join('\\0') + '\\0' + workspace.pages.map((page) => page.path).sort().join('\\0');
  const [snapshot, setSnapshot] = useState<{ term: string; branch: string; viewer: string; scope: string; result: Results }>();
  const [loading, setLoading] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const resultLinks = useRef<HTMLAnchorElement[]>([]);
  const term = query.trim();
  const records = snapshot?.term === term && snapshot.branch === workspace.activeBranchId && snapshot.viewer === workspace.viewerId && snapshot.scope === permissionScope ? snapshot.result : undefined;
  const sections = workspace.pages.filter((page) => term && page.label.toLocaleLowerCase().includes(term.toLocaleLowerCase()));
  useEffect(() => {
    const open = (event: KeyboardEvent) => { if (enabled && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); input.current?.focus(); } };
    window.addEventListener('keydown', open);
    return () => window.removeEventListener('keydown', open);
  }, [enabled]);
  useEffect(() => {
    let live = true;
    setSnapshot(undefined);
    if (!enabled || term.length < 2 || !workspace.activeBranchId) { setLoading(false); return; }
    setLoading(true);
    const timer = setTimeout(() => {
      searchRecords(term, workspace).then((result) => { if (live && workspace.activeBranchId) setSnapshot({ term, branch: workspace.activeBranchId, viewer: workspace.viewerId, scope: permissionScope, result }); }).catch(() => { if (live && workspace.activeBranchId) setSnapshot({ term, branch: workspace.activeBranchId, viewer: workspace.viewerId, scope: permissionScope, result: { items: [], incomplete: true } }); }).finally(() => { if (live) setLoading(false); });
    }, 300);
    return () => { live = false; clearTimeout(timer); };
  }, [term, enabled, workspace]);
  const results: Result[] = [...sections.map((p) => ({ path: p.path, title: p.label, detail: 'قسم', icon: p.icon })), ...(records?.items ?? [])];
  return <div className="search" onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setQuery(''); }}>
    <Icon name="search" />
    <input ref={input} type="search" disabled={!enabled} maxLength={128} aria-label="بحث شامل" placeholder="ابحث عن صنف أو طلب أو قسم…" value={query}
      onChange={(event) => setQuery(event.target.value)}
      onKeyDown={(event) => { if (event.key === 'Escape') setQuery(''); if (event.key === 'ArrowDown' && resultLinks.current[0]) { event.preventDefault(); resultLinks.current[0].focus(); } }} />
    {enabled && term && <div className="matches" aria-label="نتائج البحث">
      {results.map((result, i) => <a ref={(node) => { if (node) resultLinks.current[i] = node; else delete resultLinks.current[i]; }} key={result.path + result.detail + result.title} href={result.path} data-search-term={result.term} onKeyDown={(event) => { if (event.key === 'ArrowDown') { event.preventDefault(); resultLinks.current[i + 1]?.focus(); } if (event.key === 'ArrowUp') { event.preventDefault(); (resultLinks.current[i - 1] ?? input.current)?.focus(); } if (event.key === 'Escape') { event.preventDefault(); setQuery(''); input.current?.focus(); } }} onClick={() => setQuery('')}>
        <Icon name={result.icon} /><span>{result.title}<small>{result.detail}</small></span>
      </a>)}
      {loading && <p role="status">جارٍ البحث في الفرع…</p>}
      {!loading && !results.length && <p role="status">لا توجد نتائج مطابقة.</p>}
      {records?.incomplete && <p role="status">تعذّر البحث في بعض المصادر. تحقق من الاتصال والصلاحيات.</p>}
    </div>}
  </div>;
}
