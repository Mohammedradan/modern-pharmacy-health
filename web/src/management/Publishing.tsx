import './management.css';
import { useEffect, useMemo, useState } from 'react';
import { offerStatuses, statusLabel, statusLabels as labelsFor } from '../lib/statuses';
import { currencyDisplay } from '../lib/formatters';
import { api } from '../dashboard';
import type { Workspace } from '../dashboard';
import { Button, Notice, SearchField, SelectField } from '../ui/controls';
import { confirmAction } from '../ui/confirm';
import { DialogActions, DialogCancel, DialogFrame } from '../ui/dialog';
import { useUnsavedGuard } from '../ui/unsaved';
import { DataTable, Pagination } from '../ui/data';
import { formatOfferPrice, numberText, offerList, pageCount, pageSize, priceMinorInput, problem, type Offer } from './model';

const statusLabels = labelsFor(offerStatuses);
const labels: Record<string, string> = { approve: 'اعتماد ونشر', reject: 'رفض', publish: 'نشر', pause: 'إيقاف مؤقت' };
const localDateTime = (value: string | null | undefined) => {
  if (!value) return '';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  const pad = (part: number) => String(part).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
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
  const editGuard = useUnsavedGuard(editing?.offerId ?? null);
  const [error, setError] = useState('');
  const [dialogError, setDialogError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const canPublish = workspace.permissions?.includes('offers.publish') === true;
  async function load() {
    setError('');
    try {
      const params = new URLSearchParams({ status, limit: String(pageSize), offset: String((page - 1) * pageSize), workspace: '1' });
      if (category) params.set('category', category);
      if (query.trim()) params.set('q', query.trim());
      const raw: unknown = await api.request('/admin/offers?' + params.toString());
      const result = offerList.parse(raw);
      setRows(result.offers); setTotal(result.filteredTotal ?? result.total ?? result.offers.length); setCounts(result.byStatus ?? {}); setFeatured(result.featured ?? 0);
    } catch (cause) { setError(problem(cause)); }
  }
  useEffect(() => { void load(); }, [status, category, query, page]);
  const categories = useMemo(() => [{ value: '', label: 'كل الفئات' }, ...Array.from(new Map(rows.flatMap((row) => row.entity?.categoryCode && row.entity.categoryName ? [[row.entity.categoryCode, row.entity.categoryName] as const] : [])).entries()).map(([value, label]) => ({ value, label }))], [rows]);
  async function command(offer: Offer, action: string, payload: Record<string, unknown> = {}, report = setError) {
    setBusy(true); report(''); setNotice('');
    try {
      await api.request('/admin/offers/' + encodeURIComponent(offer.offerId), { method: 'PATCH', body: { action, ...payload } });
      setNotice(action === 'featured' ? 'تم تحديث ظهور العرض المميز.' : 'تم تحديث حالة العرض.');
      setReviewing(null); await load();
    } catch (cause) { report(problem(cause)); }
    finally { setBusy(false); }
  }
  async function changeVisibility(offer: Offer, action: 'publish' | 'pause') {
    const pausing = action === 'pause';
    if (!(await confirmAction(
      pausing
        ? `سيختفي العرض «${offer.title}» من المتجر فورًا حتى يُعاد نشره.`
        : `سيظهر العرض «${offer.title}» لعملاء المتجر خلال فترة صلاحيته.`,
      { title: pausing ? 'إيقاف العرض مؤقتًا' : 'نشر العرض', confirmLabel: pausing ? 'إيقاف العرض' : 'نشر العرض', destructive: pausing },
    ))) return;
    await command(offer, action, { note: '' });
  }
  async function reviewDecision(form: FormData) {
    if (!reviewing) return;
    const note = String(form.get('note') ?? '').trim();
    if (note.length < 8) { setDialogError('ملاحظة القرار يجب ألا تقل عن 8 أحرف.'); return; }
    await command(reviewing.offer, reviewing.action, { note }, setDialogError);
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
    if (title.length < 2 || !Number.isInteger(order) || order < 0 || !startsAt || (!price && !discountRaw)) { setDialogError('تحقق من العنوان والترتيب والتاريخ والسعر أو الخصم.'); return; }
    let priceMinor: string | null = null;
    if (price) {
      try { priceMinor = priceMinorInput(price); }
      catch { setDialogError('السعر غير صالح.'); return; }
    }
    const discountPercent = discountRaw ? Number(discountRaw) : null;
    if (discountPercent !== null && (!Number.isInteger(discountPercent) || discountPercent < 1 || discountPercent > 100)) { setDialogError('أدخل خصمًا صحيحًا بين 1 و100٪.'); return; }
    if (!['offer', 'service', 'package'].includes(kind)) { setDialogError('اختر نوع عرض صالحًا.'); return; }
    const startsTime = new Date(startsAt).getTime();
    const endsTime = endsAt ? new Date(endsAt).getTime() : null;
    if (!Number.isFinite(startsTime)) { setDialogError('تاريخ البداية غير صالح.'); return; }
    if (endsTime !== null && !Number.isFinite(endsTime)) { setDialogError('تاريخ الانتهاء غير صالح.'); return; }
    if (endsTime !== null && endsTime < startsTime) { setDialogError('تاريخ الانتهاء يجب ألا يسبق تاريخ البداية.'); return; }
    setBusy(true); setDialogError('');
    try {
      await api.request('/admin/offers/' + encodeURIComponent(editing.offerId), { method: 'PATCH', body: { action: 'edit', title, description, kind, priceMinor, discountPercent, startsAt: new Date(startsAt).toISOString(), endsAt: endsAt ? new Date(endsAt).toISOString() : null, targetCategories: targets } });
      await api.request('/admin/offers/' + encodeURIComponent(editing.offerId), { method: 'PATCH', body: { action: 'reorder', displayOrder: order } });
      setEditing(null); setNotice('تم حفظ بيانات العرض وترتيب ظهوره.'); await load();
    } catch (cause) { setDialogError(problem(cause)); }
    finally { setBusy(false); }
  }
  const review = (offer: Offer, action: 'approve' | 'reject') => { setDialogError(''); setReviewing({ offer, action }); };
  const amount = (offer: Offer) => formatOfferPrice(offer);
  function actions(offer: Offer) {
    if (!canPublish) return '—';
    return <span className="management-row-actions">
      {offer.status === 'pending_review' && <><Button disabled={busy} onClick={() => review(offer, 'approve')}>{labels.approve}</Button><Button className="negative" disabled={busy} onClick={() => review(offer, 'reject')}>{labels.reject}</Button></>}
      {(offer.status === 'draft' || offer.status === 'paused') && <Button disabled={busy} onClick={() => void changeVisibility(offer, 'publish')}>{labels.publish}</Button>}
      {offer.status === 'published' && <><Button className="negative" disabled={busy} onClick={() => void changeVisibility(offer, 'pause')}>{labels.pause}</Button><Button className="quiet" disabled={busy} onClick={() => void command(offer, 'featured', { isFeatured: !offer.isFeatured })}>{offer.isFeatured ? 'إلغاء التمييز' : 'تمييز'}</Button></>}
      {['draft', 'paused', 'pending_review'].includes(offer.status) && <Button className="quiet" disabled={busy} onClick={() => { setDialogError(''); setEditing(offer); }}>تعديل</Button>}
    </span>;
  }
  return <section className="management-page">
    <header className="management-heading"><div><span>مراجعة ظهور المحتوى</span><h1>العروض والنشر</h1><p>اعتماد العروض وتنظيم ترتيبها وظهورها في المتجر.</p></div><Button className="quiet management-refresh" icon="refresh" onClick={() => void load()}>تحديث</Button></header>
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
        { label: 'الحالة', cell: (row) => <span className={'management-status status-badge offer-row-status ' + row.status}>{statusLabel(offerStatuses, row.status)}</span> },
        { label: 'ترتيب الظهور', cell: (row) => <span className="tabular-nums">{row.isFeatured ? 'مميزة · ' : ''}{numberText(row.displayOrder ?? 0)}</span> },
        { label: 'الإجراء', cell: (row) => actions(row) },
      ]} />
    <Pagination page={page} pages={pageCount(total, page, rows.length)} onChange={setPage} />
    {editing && <DialogFrame className="management-dialog management-dialog-wide" title="تعديل العرض" busy={busy} guard={editGuard} onClose={() => setEditing(null)} footer={<DialogActions><Button type="submit" form="publishing-offer-edit-form" disabled={busy}>{busy ? 'جارٍ الحفظ…' : 'حفظ التعديلات'}</Button><DialogCancel disabled={busy} /></DialogActions>}><form id="publishing-offer-edit-form" onChange={() => editGuard.mark()} onSubmit={(event) => { event.preventDefault(); void saveEdit(new FormData(event.currentTarget)); }}>
      <div className="management-fields">
        <label className="wide">العنوان<input name="title" required minLength={2} maxLength={160} defaultValue={editing.title} /></label>
        <label>النوع<select name="kind" defaultValue={editing.kind}><option value="offer">عرض</option><option value="service">خدمة</option><option value="package">باقة</option></select></label>
        <label>السعر ({editing.currencyCode ? currencyDisplay(editing.currencyCode) : 'العملة غير محددة'})<bdi dir="ltr"><input name="price" type="number" min="0" max="1000000000" step="1" inputMode="numeric" defaultValue={editing.priceMinor == null ? '' : String(editing.priceMinor)} /></bdi><small>أدخل المبلغ عددًا صحيحًا بالوحدة الصغرى (بدون كسور عشرية).</small></label>
        <label>نسبة الخصم %<bdi dir="ltr"><input name="discountPercent" type="number" min="1" max="100" step="1" inputMode="numeric" defaultValue={editing.discountPercent ?? ''} /></bdi></label>
        <label>يبدأ في<bdi dir="ltr"><input name="startsAt" type="datetime-local" required defaultValue={localDateTime(editing.startsAt)} /></bdi></label>
        <label>ينتهي في<bdi dir="ltr"><input name="endsAt" type="datetime-local" defaultValue={localDateTime(editing.endsAt)} /></bdi></label>
        <label>ترتيب الظهور<bdi dir="ltr"><input name="displayOrder" type="number" min={0} step={1} className="tabular-nums" defaultValue={editing.displayOrder ?? 0} /></bdi></label>
        <label className="wide">الفئات المستهدفة (مفصولة بفواصل)<bdi dir="ltr"><input name="targetCategories" maxLength={500} defaultValue={editing.targetCategories?.join(', ') ?? ''} /></bdi></label>
        <label className="wide">الوصف<textarea name="description" maxLength={1000} rows={4} defaultValue={editing.description ?? ''} /></label>
      </div>
      {dialogError && <Notice kind="error">{dialogError}</Notice>}
    </form></DialogFrame>}
    {reviewing && <DialogFrame className="management-dialog" title={labels[reviewing.action] + ' · ' + reviewing.offer.title} busy={busy} onClose={() => setReviewing(null)} footer={<DialogActions><Button type="submit" form="publishing-offer-review-form" className={reviewing.action === 'reject' ? 'negative' : ''} disabled={busy}>{busy ? 'جارٍ الإرسال…' : labels[reviewing.action]}</Button><DialogCancel disabled={busy} initialFocus={reviewing.action === 'reject'} /></DialogActions>}><form id="publishing-offer-review-form" onSubmit={(event) => { event.preventDefault(); void reviewDecision(new FormData(event.currentTarget)); }}>
      <p>أدخل ملاحظة موثقة للقرار (8 أحرف على الأقل).</p>
      <label>ملاحظة القرار<textarea name="note" rows={4} minLength={8} maxLength={500} required /></label>
      {dialogError && <Notice kind="error">{dialogError}</Notice>}
    </form></DialogFrame>}
  </section>;
}
