import './management.css';
import { useEffect, useMemo, useState } from 'react';
import { api } from '../dashboard';
import type { Workspace } from '../dashboard';
import { activeStatuses, statusLabel } from '../lib/statuses';
import { Button, Notice, SearchField } from '../ui/controls';
import { confirmDiscard, useUnsavedChanges } from '../ui/unsaved';
import { DataTable, Pagination } from '../ui/data';
import { categoryList, pageCount, pageSize, problem, type Category } from './model';
import { FieldBuilder } from './FieldBuilder';
import {
  editableFields,
  parseSchemaJson,
  schemaJson,
  toSchema,
  validateFields,
  type CustomField,
} from './field-schema';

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
    const nextFields = editableFields(next?.customFields);
    setDirty(false); setError(''); setCreate(creating); setEdit(next);
    setFields(nextFields);
    setAdvanced(false);
    setAdvancedText(schemaJson(nextFields));
    setAdvancedError('');
  }
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [fields, setFields] = useState<CustomField[]>([]);
  const [advanced, setAdvanced] = useState(false);
  const [advancedText, setAdvancedText] = useState('[]');
  const [advancedError, setAdvancedError] = useState('');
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
    // The visual builder owns the schema; the JSON view is only another editor
    // for the same state and must be valid before anything is saved.
    if (edit?.code !== 'customer') {
      const issues = validateFields(fields);
      if (issues.length) { setError(issues[0]!); return; }
      if (advanced && advancedError) { setError('صحّح صياغة JSON في الوضع المتقدم قبل الحفظ.'); return; }
    }
    const body = {
      nameAr,
      description,
      ...((edit?.code !== 'customer') ? { customFieldsSchema: toSchema(fields) } : {}),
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
        {edit?.code !== 'customer' && (
          <div className="wide field-builder-shell">
            <FieldBuilder
              fields={fields}
              onChange={(next) => {
                setFields(next);
                setAdvancedError('');
                if (advanced) setAdvancedText(schemaJson(next));
                setDirty(true);
              }}
              disabled={busy}
            />
            <div className="field-builder-advanced">
              <button
                type="button"
                className="field-builder-toggle"
                aria-expanded={advanced}
                aria-controls="registration-fields-json"
                onClick={() => {
                  if (!advanced) {
                    setAdvancedText(schemaJson(fields));
                    setAdvancedError('');
                  }
                  setAdvanced(!advanced);
                }}
              >
                وضع متقدم (JSON)
                <span aria-hidden="true">{advanced ? 'إخفاء' : 'إظهار'}</span>
              </button>
              {advanced && (
                <div className="field-builder-json" id="registration-fields-json">
                  <label>
                    مصدر الحقول بصيغة JSON
                    <textarea
                      aria-label="محرر JSON لحقول التسجيل"
                      rows={8}
                      dir="ltr"
                      spellCheck={false}
                      value={advancedText}
                      aria-invalid={advancedError ? true : undefined}
                      aria-describedby="registration-fields-help"
                      onChange={(event) => {
                        const text = event.target.value;
                        setAdvancedText(text);
                        setDirty(true);
                        const result = parseSchemaJson(text);
                        if (result.ok) {
                          setFields(result.fields);
                          setAdvancedError('');
                        } else {
                          setAdvancedError(result.error);
                        }
                      }}
                    />
                  </label>
                  {advancedError ? (
                    <Notice kind="error">{advancedError}</Notice>
                  ) : (
                    <Notice kind="success">الصياغة صحيحة ومتزامنة مع المنشئ المرئي.</Notice>
                  )}
                  <small id="registration-fields-help">
                    كل حقل: key وlabel وtype وrequired وmaxLength، ولمحرر القائمة options وdefaultValue للنوع select.
                  </small>
                </div>
              )}
            </div>
          </div>
        )}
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
