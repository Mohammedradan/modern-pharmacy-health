import './management.css';
import { useEffect, useMemo, useState } from 'react';
import { z } from 'zod';
import { api } from '../dashboard';
import type { Workspace } from '../dashboard';
import { activeStatuses, statusLabel } from '../lib/statuses';
import { Button, Notice, SearchField } from '../ui/controls';
import { confirmDiscard, useUnsavedChanges } from '../ui/unsaved';
import { DataTable, Pagination } from '../ui/data';
import { categoryList, pageCount, pageSize, problem, type Category } from './model';

const fieldsSchema = z.array(z.object({
  key: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/),
  label: z.string().min(1),
  type: z.enum(['text', 'number', 'date']),
  maxLength: z.number().int().min(1).max(500),
  required: z.boolean(),
}));

export function Categories({ workspace }: { workspace: Workspace }) {
  const [rows, setRows] = useState<Category[]>([]);
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [edit, setEdit] = useState<Category | null>(null);
  const [create, setCreate] = useState(false);
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  useUnsavedChanges(dirty);
  /** Close the form or swap it for another record. */
  async function show(next: Category | null, creating = false) {
    if (dirty && !(await confirmDiscard())) return;
    setDirty(false); setError(''); setCreate(creating); setEdit(next);
  }
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const canManage = workspace.permissions?.includes('categories.manage') === true;
  async function load() {
    setError('');
    try {
      const raw: unknown = await api.request('/admin/categories');
      setRows(categoryList.parse(raw).categories);
    } catch (cause) { setError(problem(cause)); }
  }
  useEffect(() => { void load(); }, []);
  const filtered = useMemo(() => rows.filter((item) =>
    (item.nameAr + ' ' + item.code + ' ' + (item.description ?? '')).toLowerCase().includes(query.trim().toLowerCase())), [rows, query]);
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const visible = filtered.slice((page - 1) * pageSize, page * pageSize);
  async function save(form: FormData) {
    const code = String(form.get('code') ?? '').trim();
    const nameAr = String(form.get('nameAr') ?? '').trim();
    const description = String(form.get('description') ?? '').trim();
    let customFieldsSchema: z.infer<typeof fieldsSchema>;
    try { customFieldsSchema = fieldsSchema.parse(JSON.parse(String(form.get('customFieldsSchema') ?? '[]'))); }
    catch { setError('تحقق من صيغة حقول التسجيل؛ استخدم مصفوفة JSON صحيحة.'); return; }
    const body = {
      nameAr,
      description,
      ...((edit?.code !== 'customer') ? { customFieldsSchema } : {}),
      allowSelfRegistration: form.get('allowSelfRegistration') === 'on',
      requiresAdminApproval: form.get('requiresAdminApproval') === 'on',
      autoPublishOffers: form.get('autoPublishOffers') === 'on',
      isActive: form.get('isActive') === 'on',
      ...(!edit ? { code, icon: 'building', enabledModules: ['profile', 'stats'] } : {}),
    };
    setBusy(true); setError(''); setNotice('');
    try {
      if (edit) await api.request('/admin/categories/' + encodeURIComponent(edit.code), { method: 'PATCH', body });
      else await api.request('/admin/categories', { method: 'POST', body });
      setNotice('تم حفظ الفئة بنجاح.'); setDirty(false); setCreate(false); setEdit(null); await load();
    } catch (cause) { setError(problem(cause)); }
    finally { setBusy(false); }
  }
  return <section className="management-page">
    <header className="management-heading"><div><span>إدارة التسجيل والجهات</span><h1>الفئات والجهات</h1><p>إعداد أنواع الحسابات ومتطلبات التسجيل الذاتي واعتماد الجهات.</p></div>
      <div className="management-actions"><Button className="quiet management-refresh" icon="refresh" onClick={() => void load()}>تحديث</Button>{canManage && <Button icon="plus" onClick={() => void show(null, true)}>فئة جديدة</Button>}</div>
    </header>
    {notice && <Notice kind="success">{notice}</Notice>}{error && <Notice kind="error">{error}</Notice>}
    {(create || edit) && <form key={edit?.code ?? 'new'} className="management-form" onChange={() => setDirty(true)} onSubmit={(event) => { event.preventDefault(); void save(new FormData(event.currentTarget)); }}>
      <h2>{edit ? 'تعديل الفئة' : 'إنشاء فئة'}</h2>
      <div className="management-fields">
        <label>رمز الفئة<input name="code" required minLength={2} maxLength={32} pattern="[a-z0-9_-]+" defaultValue={edit?.code ?? ''} disabled={Boolean(edit)} /></label>
        <label>اسم الفئة<input name="nameAr" required minLength={2} maxLength={80} defaultValue={edit?.nameAr ?? ''} /></label>
        <label className="wide">الوصف<textarea name="description" maxLength={500} rows={3} defaultValue={edit?.description ?? ''} /></label>
        {edit?.code !== 'customer' && <label className="wide">حقول التسجيل الإضافية (JSON)<textarea name="customFieldsSchema" rows={5} dir="ltr" defaultValue={JSON.stringify(edit?.customFields ?? [], null, 2)} aria-describedby="registration-fields-help" /><small id="registration-fields-help">كل حقل: key وlabel وtype وmaxLength وrequired.</small></label>}
      </div>
      <div className="management-checks">
        <label><input type="checkbox" name="allowSelfRegistration" defaultChecked={edit?.allowSelfRegistration ?? false} /> السماح بالتسجيل الذاتي</label>
        <label><input type="checkbox" name="requiresAdminApproval" defaultChecked={edit?.requiresAdminApproval ?? false} /> يتطلب اعتماد الإدارة</label>
        <label><input type="checkbox" name="autoPublishOffers" defaultChecked={edit?.autoPublishOffers ?? false} /> النشر التلقائي للعروض</label>
        <label><input type="checkbox" name="isActive" defaultChecked={edit?.isActive ?? true} /> الفئة نشطة</label>
      </div>
      <div className="management-actions"><Button type="submit" disabled={busy}>{busy ? 'جارٍ الحفظ…' : 'حفظ'}</Button><Button className="quiet" onClick={() => void show(null)}>إلغاء</Button></div>
    </form>}
    <div className="management-filters"><SearchField label="بحث في الفئات" value={query} onChange={(value) => { setQuery(value); setPage(1); }} /><span className="tabular-nums">{filtered.length} فئة</span></div>
    <DataTable label="الفئات والجهات" rows={visible} rowKey={(row) => row.code} empty="لا توجد فئات مطابقة."
      columns={[
        { label: 'الفئة', cell: (row) => <><strong>{row.nameAr}</strong><small dir="ltr">{row.code}</small></> },
        { label: 'التسجيل الذاتي', cell: (row) => row.allowSelfRegistration ? 'متاح' : 'متوقف' },
        { label: 'الاعتماد', cell: (row) => row.requiresAdminApproval ? 'مطلوب' : 'غير مطلوب' },
        { label: 'الحالة', cell: (row) => <span className={'management-status status-badge ' + (row.isActive === false ? 'inactive' : 'active')}>{statusLabel(activeStatuses, row.isActive === false ? 'inactive' : 'active')}</span> },
        { label: 'الإجراء', cell: (row) => canManage ? <Button className="quiet" onClick={() => void show(row)}>تعديل</Button> : '—' },
      ]} />
    <Pagination page={page} pages={pageCount(filtered.length, page, visible.length)} onChange={setPage} />
  </section>;
}
