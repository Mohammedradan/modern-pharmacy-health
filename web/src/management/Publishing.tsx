import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../dashboard';
import type { Workspace } from '../dashboard';
import { Button, Notice, SearchField, SelectField } from '../ui/controls';
import { DataTable, Pagination } from '../ui/data';
import { numberText, offerList, pageCount, pageSize, problem, type Offer } from './model';

const statusLabels: Record<Offer['status'], string> = { draft: 'مسودة', pending_review: 'بانتظار المراجعة', published: 'منشورة', paused: 'موقوفة', rejected: 'مرفوضة' };
const labels: Record<string, string> = { approve: 'اعتماد ونشر', reject: 'رفض', publish: 'نشر', pause: 'إيقاف مؤقت' };
const localDateTime = (value: string | null | undefined) => {
  if (!value) return '';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  const pad = (part: number) => String(part).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
};
const minorToMajor = (value: number | string | null | undefined) => {
  if (value == null) return '';
  const minor = String(value).padStart(3, '0');
  return `${minor.slice(0, -2)}.${minor.slice(-2)}`;
};
const formatMinor = (value: number | string) => {
  const digits = String(value).padStart(3, '0');
  return `${BigInt(digits.slice(0, -2)).toLocaleString('en-US')}.${digits.slice(-2)}`;
};

export function Publishing({ workspace }: { workspace: Workspace }) {
  const [rows, setRows] = useState<Offer[]>([]);
  const [total, setTotal] = useState(0);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [featured, setFeatured] = useState(0);
  const [status, setStatus] = useState('all');
  const [category, setCategory] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<Offer | null>(null);
  const [reviewing, setReviewing] = useState<{ offer: Offer; action: 'approve' | 'reject' } | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const editDialog = useRef<HTMLDialogElement>(null);
  const reviewDialog = useRef<HTMLDialogElement>(null);
  const canPublish = workspace.permissions?.includes('offers.publish') === true;
  async function load() {
    setError('');
    try {
      const params = new URLSearchParams({ status, limit: String(pageSize), offset: String((page - 1) * pageSize) });
      if (category) params.set('category', category);
      if (query.trim()) params.set('q', query.trim());
      const raw: unknown = await api.request('/admin/offers?' + params.toString());
      const result = offerList.parse(raw);
      setRows(result.offers); setTotal(result.filteredTotal ?? result.total ?? result.offers.length); setCounts(result.byStatus ?? {}); setFeatured(result.featured ?? 0);
    } catch (cause) { setError(problem(cause)); }
  }
  useEffect(() => { void load(); }, [status, category, query, page]);
  useEffect(() => {
    if (editing) editDialog.current?.showModal();
    else if (editDialog.current?.open) editDialog.current.close();
    if (reviewing) reviewDialog.current?.showModal();
    else if (reviewDialog.current?.open) reviewDialog.current.close();
  }, [editing, reviewing]);
  const categories = useMemo(() => [{ value: '', label: 'كل الفئات' }, ...Array.from(new Map(rows.flatMap((row) => row.entity?.categoryCode && row.entity.categoryName ? [[row.entity.categoryCode, row.entity.categoryName] as const] : [])).entries()).map(([value, label]) => ({ value, label }))], [rows]);
  async function command(offer: Offer, action: string, payload: Record<string, unknown> = {}) {
    setBusy(true); setError(''); setNotice('');
    try {
      await api.request('/admin/offers/' + encodeURIComponent(offer.offerId), { method: 'PATCH', body: { action, ...payload } });
      setNotice(action === 'featured' ? 'تم تحديث ظهور العرض المميز.' : 'تم تحديث حالة العرض.');
      setEditing(null); await load();
    } catch (cause) { setError(problem(cause)); }
    finally { setBusy(false); }
  }
  async function reviewDecision(form: FormData) {
    if (!reviewing) return;
    const note = String(form.get('note') ?? '').trim();
    if (note.length < 8) { setError('ملاحظة القرار يجب ألا تقل عن 8 أحرف.'); return; }
    const selected = reviewing;
    setReviewing(null);
    await command(selected.offer, selected.action, { note });
  }
  async function saveEdit(form: FormData) {
    if (!editing) return;
    const title = String(form.get('title') ?? '').trim();
    const description = String(form.get('description') ?? '').trim();
    const order = Number(form.get('displayOrder'));
    const price = String(form.get('price') ?? '').trim();
    const discountRaw = String(form.get('discountPercent') ?? '').trim();
    const startsAt = String(form.get('startsAt') ?? '');
    const endsAt = String(form.get('endsAt') ?? '');
    const kind = String(form.get('kind') ?? 'offer');
    const targets = String(form.get('targetCategories') ?? '').split(',').map((item) => item.trim()).filter(Boolean);
    if (title.length < 2 || !Number.isInteger(order) || order < 0 || !startsAt || (!price && !discountRaw)) { setError('تحقق من العنوان والترتيب والتاريخ والسعر أو الخصم.'); return; }
    if (price && !/^\\d{1,12}(?:\\.\\d{1,2})?$/.test(price)) { setError('السعر غير صالح.'); return; }
    const discountPercent = discountRaw ? Number(discountRaw) : null;
    if (discountPercent !== null && (!Number.isInteger(discountPercent) || discountPercent < 1 || discountPercent > 100)) { setError('أدخل خصمًا صحيحًا بين 1 و100٪.'); return; }
    const [whole = '0', fraction = ''] = price.split('.');
    const priceMinor = price ? (BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0') || '0')).toString() : null;
    if (!['offer', 'service', 'package'].includes(kind)) { setError('اختر نوع عرض صالحًا.'); return; }
    setBusy(true); setError('');
    try {
      await api.request('/admin/offers/' + encodeURIComponent(editing.offerId), { method: 'PATCH', body: { action: 'edit', title, description, kind, priceMinor, discountPercent, startsAt: new Date(startsAt).toISOString(), endsAt: endsAt ? new Date(endsAt).toISOString() : null, targetCategories: targets } });
      await api.request('/admin/offers/' + encodeURIComponent(editing.offerId), { method: 'PATCH', body: { action: 'reorder', displayOrder: order } });
      setEditing(null); setNotice('تم حفظ بيانات العرض وترتيب ظهوره.'); await load();
    } catch (cause) { setError(problem(cause)); }
    finally { setBusy(false); }
  }
  const amount = (offer: Offer) => offer.discountPercent ? `خصم ${numberText(offer.discountPercent)}٪` : offer.priceMinor != null ? `${formatMinor(offer.priceMinor)} ${offer.currencyCode ?? ''}` : '—';
  function actions(offer: Offer) {
    if (!canPublish) return '—';
    return <span className="management-row-actions">
      {offer.status === 'pending_review' && <><Button disabled={busy} onClick={() => setReviewing({ offer, action: 'approve' })}>{labels.approve}</Button><Button className="danger" disabled={busy} onClick={() => setReviewing({ offer, action: 'reject' })}>{labels.reject}</Button></>}
      {(offer.status === 'draft' || offer.status === 'paused') && <Button disabled={busy} onClick={() => void command(offer, 'publish', { note: '' })}>{labels.publish}</Button>}
      {offer.status === 'published' && <><Button className="quiet" disabled={busy} onClick={() => void command(offer, 'pause', { note: '' })}>{labels.pause}</Button><Button className="quiet" disabled={busy} onClick={() => void command(offer, 'featured', { isFeatured: !offer.isFeatured })}>{offer.isFeatured ? 'إلغاء التمييز' : 'تمييز'}</Button></>}
      {['draft', 'paused', 'pending_review'].includes(offer.status) && <Button className="quiet" disabled={busy} onClick={() => setEditing(offer)}>تعديل</Button>}
    </span>;
  }
  return <section className="management-page">
    <header className="management-heading"><div><span>مراجعة ظهور المحتوى</span><h1>العروض والنشر</h1><p>اعتماد العروض وتنظيم ترتيبها وظهورها في المتجر.</p></div><Button icon="refresh" onClick={() => void load()}>تحديث</Button></header>
    <div className="management-metrics">{[['كل العروض', total], ['بانتظار المراجعة', counts.pending_review ?? 0], ['منشورة', counts.published ?? 0], ['مميزة', featured], ['موقوفة', counts.paused ?? 0]].map(([label, value]) => <div key={label}><span>{label}</span><strong className="tabular-nums">{numberText(Number(value))}</strong></div>)}</div>
    {notice && <Notice kind="success">{notice}</Notice>}{error && <Notice kind="error">{error}</Notice>}
    <div className="management-filters"><SearchField label="بحث في العروض" value={query} onChange={(value) => { setQuery(value); setPage(1); }} />
      <SelectField label="حالة العرض" value={status} onChange={(value) => { setStatus(value); setPage(1); }} options={[{ value: 'all', label: 'كل الحالات' }, ...Object.entries(statusLabels).map(([value, label]) => ({ value, label }))]} />
      <SelectField label="فئة الجهة" value={category} onChange={(value) => { setCategory(value); setPage(1); }} options={categories} />
    </div>
    <DataTable label="العروض والنشر" rows={rows} rowKey={(row) => row.offerId} empty="لا توجد عروض مطابقة للتصفية."
      columns={[
        { label: 'العرض', cell: (row) => <><strong>{row.title}</strong><small>{row.kind === 'service' ? 'خدمة' : row.kind === 'package' ? 'باقة' : 'عرض'}</small></> },
        { label: 'الجهة', cell: (row) => <>{row.entity?.businessName ?? '—'}<small>{row.entity?.categoryName ?? ''}</small></> },
        { label: 'السعر / الخصم', cell: (row) => <span className="tabular-nums">{amount(row)}</span> },
        { label: 'الحالة', cell: (row) => <span className={'management-status ' + row.status}>{statusLabels[row.status]}</span> },
        { label: 'الظهور', cell: (row) => <span className="tabular-nums">{row.isFeatured ? 'مميزة · ' : ''}{numberText(row.displayOrder ?? 0)}</span> },
        { label: 'الإجراء', cell: (row) => actions(row) },
      ]} />
    <Pagination page={page} pages={pageCount(total, page, rows.length)} onChange={setPage} />
    {editing && <dialog ref={editDialog} className="management-dialog" aria-labelledby="offer-edit-title" onCancel={(event) => { event.preventDefault(); if (!busy) setEditing(null); }}><form onSubmit={(event) => { event.preventDefault(); void saveEdit(new FormData(event.currentTarget)); }}>
      <h2 id="offer-edit-title">تعديل العرض</h2>
      <div className="management-fields">
        <label className="wide">العنوان<input name="title" required minLength={2} maxLength={160} defaultValue={editing.title} /></label>
        <label>النوع<select name="kind" defaultValue={editing.kind}><option value="offer">عرض</option><option value="service">خدمة</option><option value="package">باقة</option></select></label>
        <label>السعر بالريال<input name="price" type="number" min="0.01" step="0.01" inputMode="decimal" defaultValue={minorToMajor(editing.priceMinor)} /></label>
        <label>نسبة الخصم ٪<input name="discountPercent" type="number" min="1" max="100" step="1" inputMode="numeric" defaultValue={editing.discountPercent ?? ''} /></label>
        <label>يبدأ في<input name="startsAt" type="datetime-local" required defaultValue={localDateTime(editing.startsAt)} /></label>
        <label>ينتهي في<input name="endsAt" type="datetime-local" defaultValue={localDateTime(editing.endsAt)} /></label>
        <label>ترتيب الظهور<input name="displayOrder" type="number" min={0} step={1} className="tabular-nums" defaultValue={editing.displayOrder ?? 0} /></label>
        <label className="wide">الفئات المستهدفة (مفصولة بفواصل)<input name="targetCategories" maxLength={500} defaultValue={editing.targetCategories?.join(', ') ?? ''} /></label>
        <label className="wide">الوصف<textarea name="description" maxLength={1000} rows={4} defaultValue={editing.description ?? ''} /></label>
      </div>
      <div className="management-actions"><Button type="submit" disabled={busy}>{busy ? 'جارٍ الحفظ…' : 'حفظ التعديلات'}</Button><Button className="quiet" onClick={() => setEditing(null)}>إلغاء</Button></div>
    </form></dialog>}
    {reviewing && <dialog ref={reviewDialog} className="management-dialog" aria-labelledby="offer-decision-title" onCancel={(event) => { event.preventDefault(); if (!busy) setReviewing(null); }}><form onSubmit={(event) => { event.preventDefault(); void reviewDecision(new FormData(event.currentTarget)); }}>
      <h2 id="offer-decision-title">{labels[reviewing.action]} · {reviewing.offer.title}</h2><p>أدخل ملاحظة موثقة للقرار (8 أحرف على الأقل).</p>
      <label>ملاحظة القرار<textarea name="note" rows={4} minLength={8} maxLength={500} required /></label>
      <div className="management-actions"><Button type="submit" disabled={busy}>{busy ? 'جارٍ الإرسال…' : labels[reviewing.action]}</Button><Button className="quiet" onClick={() => setReviewing(null)}>إلغاء</Button></div>
    </form></dialog>}
  </section>;
}
