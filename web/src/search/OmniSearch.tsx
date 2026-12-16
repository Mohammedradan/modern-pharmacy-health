import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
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
      const response = list.parse(await api.request('/catalog/products?' + new URLSearchParams({ search: term.slice(0, 120), limit: '5' })));
      if (response.branchId !== branch) throw new Error('Branch changed');
      return response.products.map((product) => ({ path: '/app/catalog', title: product.name, detail: product.genericName || product.sku, icon: 'pill', term: product.name }));
    })());
    if (/^[A-Za-z0-9_-]{4,128}$/.test(term)) jobs.push((async () => {
      try {
        const result = z.object({ barcode: z.object({ product: z.object({ id: z.string(), name: z.string(), sku: z.string() }) }) }).parse(await api.request('/catalog/barcodes/' + encodeURIComponent(term)));
        const detail = z.object({
          branchId: z.string(),
          product: z.object({ id: z.string(), name: z.string(), sku: z.string(), isActive: z.boolean() }).passthrough(),
        }).parse(await api.request('/catalog/products/' + encodeURIComponent(result.barcode.product.id)));
        if (detail.branchId !== branch || detail.product.id !== result.barcode.product.id || !detail.product.isActive) return [];
        return [{ path: '/app/catalog', title: detail.product.name, detail: 'باركود · ' + detail.product.sku, icon: 'pill', term: detail.product.name }];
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

  if (permitted('/app/review') && workspace.permissions?.includes('treatment_requests.read')) jobs.push((async () => {
    const params = new URLSearchParams({ search: term.slice(0, 120), limit: '5' });
    const response = z.object({
      requests: z.array(z.object({
        id: z.string().min(1),
        branchId: z.string().min(1),
        requestType: z.enum(['medicine_name', 'symptom_consultation', 'prescription_image']),
        customerName: z.string().nullish(),
        medicineName: z.string().nullish(),
        createdAt: z.string(),
      })),
    }).parse(await api.request('/treatment-requests?' + params, { expectedViewer: workspace.viewerId, expectedBranch: branch }));
    if (response.requests.some((request) => request.branchId !== branch)) throw new Error('Branch changed');
    const labels: Record<string, string> = {
      medicine_name: 'طلب دواء',
      symptom_consultation: 'استشارة صيدلانية',
      prescription_image: 'طلب بوصفة أو صورة',
    };
    return response.requests.map((request) => ({
      path: '/app/review?request=' + encodeURIComponent(request.id) + '#treatment',
      title: request.customerName || request.medicineName || labels[request.requestType] || 'طلب علاج',
      detail: 'طلب علاج · ' + labels[request.requestType],
      icon: 'chat',
    }));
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
  const [snapshot, setSnapshot] = useState<{ term: string; branch: string; viewer: string; permissions: string; result: Results }>();
  const [loading, setLoading] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const first = useRef<HTMLAnchorElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const term = query.trim();
  const permissionKey = JSON.stringify([...(workspace.permissions ?? [])].sort());
  const records = snapshot?.term === term && snapshot.branch === workspace.activeBranchId && snapshot.viewer === workspace.viewerId && snapshot.permissions === permissionKey ? snapshot.result : undefined;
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
      searchRecords(term, workspace).then((result) => { if (live && workspace.activeBranchId) setSnapshot({ term, branch: workspace.activeBranchId, viewer: workspace.viewerId, permissions: permissionKey, result }); }).catch(() => { if (live && workspace.activeBranchId) setSnapshot({ term, branch: workspace.activeBranchId, viewer: workspace.viewerId, permissions: permissionKey, result: { items: [], incomplete: true } }); }).finally(() => { if (live) setLoading(false); });
    }, 300);
    return () => { live = false; clearTimeout(timer); };
  }, [term, enabled, workspace.viewerId, workspace.activeBranchId, permissionKey]);
  const results: Result[] = [...sections.map((p) => ({ path: p.path, title: p.label, detail: 'قسم', icon: p.icon })), ...(records?.items ?? [])];
  function keyboard(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') {
      event.preventDefault();
      setQuery('');
      input.current?.focus();
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const links = Array.from(list.current?.querySelectorAll<HTMLAnchorElement>('a[href]') ?? []);
    if (!links.length) return;
    event.preventDefault();
    const current = links.indexOf(document.activeElement as HTMLAnchorElement);
    if (event.key === 'ArrowDown') {
      links[Math.min(current + 1, links.length - 1)]?.focus();
    } else if (current <= 0) {
      input.current?.focus();
    } else {
      links[current - 1]?.focus();
    }
  }
  function submitFromInput(event: ReactKeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Enter' && document.activeElement === input.current) {
      const firstResult = list.current?.querySelector<HTMLAnchorElement>('a[href]');
      if (firstResult) {
        event.preventDefault();
        firstResult.click();
      }
    }
  }
  return <div className="search" onKeyDown={keyboard} onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setQuery(''); }}>
    <Icon name="search" />
    <input ref={input} type="search" disabled={!enabled} maxLength={128} aria-label="بحث شامل" aria-expanded={!!(enabled && term)} aria-controls="omni-search-matches" placeholder="ابحث عن صنف أو طلب أو قسم…" value={query}
      onChange={(event) => setQuery(event.target.value)}
      onKeyDown={submitFromInput} />
    {enabled && term && <div ref={list} id="omni-search-matches" className="matches" aria-label="نتائج البحث">
      {results.map((result, i) => <a ref={i === 0 ? first : undefined} key={result.path + result.detail + result.title} href={result.path} data-search-term={result.term} onClick={() => setQuery('')}>
        <Icon name={result.icon} /><span>{result.title}<small>{result.detail}</small></span>
      </a>)}
      {loading && <p role="status">جارٍ البحث في الفرع…</p>}
      {!loading && !results.length && <p role="status">لا توجد نتائج مطابقة.</p>}
      {records?.incomplete && <p role="status">تعذّر البحث في بعض المصادر. تحقق من الاتصال والصلاحيات.</p>}
    </div>}
  </div>;
}
