import './management.css';
import { useEffect, useMemo, useState } from 'react';
import { entityStatuses, statusLabels } from '../lib/statuses';
import { api } from '../dashboard';
import type { Workspace } from '../dashboard';
import { Button, Notice, SearchField, SelectField } from '../ui/controls';
import { DialogActions, DialogCancel, DialogFrame } from '../ui/dialog';
import { DataTable, Pagination } from '../ui/data';
import { entityList, numberText, pageCount, pageSize, problem, type EntityProfile } from './model';

type Decision = 'approve' | 'reject' | 'suspend' | 'reactivate';
const statusLabel = statusLabels(entityStatuses);
const decisionLabel: Record<Decision, string> = { approve: 'اعتماد الجهة', reject: 'رفض الجهة', suspend: 'تعليق الجهة', reactivate: 'إعادة تفعيل الجهة' };

export function Entities({ workspace }: { workspace: Workspace }) {
  const [rows, setRows] = useState<EntityProfile[]>([]);
  const [total, setTotal] = useState(0);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [status, setStatus] = useState('all');
  const [category, setCategory] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [decision, setDecision] = useState<{ row: EntityProfile; action: Decision } | null>(null);
  const [error, setError] = useState('');
  const [decisionError, setDecisionError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const canManage = workspace.permissions?.includes('entities.manage') === true;
  async function load() {
    setError('');
    try {
      const params = new URLSearchParams({ status, limit: String(pageSize), offset: String((page - 1) * pageSize) });
      if (category) params.set('category', category);
      if (search.trim()) params.set('q', search.trim());
      const raw: unknown = await api.request('/admin/entities?' + params.toString());
      const result = entityList.parse(raw);
      setRows(result.profiles); setTotal(result.filteredTotal ?? result.total ?? result.profiles.length); setCounts(result.byStatus ?? {});
    } catch (cause) { setError(problem(cause)); }
  }
  useEffect(() => { void load(); }, [status, category, search, page]);
  const categoryOptions = useMemo(() => [
    { value: '', label: 'كل الفئات' },
    ...Array.from(new Map(rows.map((row) => [row.categoryCode, row.categoryName])).entries()).map(([value, label]) => ({ value, label })),
  ], [rows]);
  async function submitDecision(form: FormData) {
    if (!decision) return;
    const note = String(form.get('note') ?? '').trim();
    if (decision.action !== 'reactivate' && note.length < 8) { setDecisionError('ملاحظة القرار يجب ألا تقل عن 8 أحرف.'); return; }
    setBusy(true); setDecisionError(''); setNotice('');
    try {
      await api.request('/admin/entities/' + encodeURIComponent(decision.row.profileId), { method: 'PATCH', body: { decision: decision.action, note } });
      setDecision(null); setNotice('تم تسجيل قرار الجهة.'); await load();
    } catch (cause) { setDecisionError(problem(cause)); }
    finally { setBusy(false); }
  }
  const decide = (row: EntityProfile, action: Decision) => { setDecisionError(''); setDecision({ row, action }); };
  const destructive = decision?.action === 'reject' || decision?.action === 'suspend';
  function action(row: EntityProfile) {
    if (row.status === 'pending') return <><Button onClick={() => decide(row, 'approve')}>اعتماد</Button><Button className="negative" onClick={() => decide(row, 'reject')}>رفض</Button></>;
    if (row.status === 'approved') return <Button className="negative" onClick={() => decide(row, 'suspend')}>تعليق</Button>;
    if (row.status === 'suspended') return <Button onClick={() => decide(row, 'reactivate')}>إعادة تفعيل</Button>;
    return '—';
  }
  const pages = pageCount(total, page, rows.length);
  return <section className="management-page">
    <header className="management-heading"><div><span>اعتماد وإدارة الحسابات</span><h1>طلبات الجهات</h1><p>مراجعة طلبات الجهات ومتابعة حالة الحساب والعروض التابعة لها.</p></div><Button className="quiet management-refresh" icon="refresh" onClick={() => void load()}>تحديث</Button></header>
    <div className="management-metrics" aria-label="ملخص الجهات">{[
      ['الإجمالي', total], ['بانتظار الاعتماد', counts.pending ?? 0], ['معتمدة', counts.approved ?? 0], ['موقوفة', counts.suspended ?? 0], ['مرفوضة', counts.rejected ?? 0],
    ].map(([label, value]) => <div key={label}><span>{label}</span><strong className="tabular-nums">{numberText(Number(value))}</strong></div>)}</div>
    {notice && <Notice kind="success">{notice}</Notice>}{error && <Notice kind="error">{error}</Notice>}
    <div className="management-filters"><SearchField label="بحث في الجهات" value={search} onChange={(value) => { setSearch(value); setPage(1); }} />
      <SelectField label="الحالة" value={status} onChange={(value) => { setStatus(value); setPage(1); }} options={[{ value: 'all', label: 'كل الحالات' }, ...Object.entries(statusLabel).map(([value, label]) => ({ value, label }))]} />
      <SelectField label="الفئة" value={category} onChange={(value) => { setCategory(value); setPage(1); }} options={categoryOptions} />
    </div>
    <DataTable label="طلبات الجهات" rows={rows} rowKey={(row) => row.profileId} empty="لا توجد جهات مطابقة للتصفية."
      columns={[
        { label: 'الجهة', cell: (row) => <><strong>{row.businessName}</strong><small>{row.categoryName}</small></> },
        { label: 'المالك والهاتف', cell: (row) => <>{row.ownerName || '—'}<small dir="ltr" className="tabular-nums">{row.phone || ''}</small></> },
        { label: 'الحالة', cell: (row) => <span className={'management-status status-badge ' + row.status}>{statusLabel[row.status]}</span> },
        { label: 'العروض', cell: (row) => <span className="tabular-nums">{numberText(row.offersCount ?? 0)} ({numberText(row.publishedOffersCount ?? 0)} منشورة)</span> },
        { label: 'الإجراء', cell: (row) => canManage ? <span className="management-row-actions">{action(row)}</span> : '—' },
      ]} />
    <Pagination page={page} pages={pages} onChange={setPage} />
    {decision && <DialogFrame className="management-dialog" title={decisionLabel[decision.action]} busy={busy} onClose={() => setDecision(null)}><form onSubmit={(event) => { event.preventDefault(); void submitDecision(new FormData(event.currentTarget)); }}>
      <p>{decision.row.businessName} · {statusLabel[decision.row.status]}</p>
      <label>ملاحظة القرار{decision.action !== 'reactivate' ? ' (8 أحرف على الأقل)' : ' (اختيارية)'}<textarea name="note" rows={4} maxLength={500} minLength={decision.action === 'reactivate' ? 0 : 8} required={decision.action !== 'reactivate'} /></label>
      {decisionError && <Notice kind="error">{decisionError}</Notice>}
      <DialogActions><Button type="submit" className={destructive ? 'negative' : ''} disabled={busy}>{busy ? 'جارٍ الإرسال…' : decisionLabel[decision.action]}</Button><DialogCancel disabled={busy} initialFocus={destructive} /></DialogActions>
    </form></DialogFrame>}
  </section>;
}
