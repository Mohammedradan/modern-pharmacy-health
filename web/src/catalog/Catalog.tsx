import { useEffect, useState } from 'react';
import { z } from 'zod';
import { api, type Workspace } from '../dashboard';
import { pageTitleForPath } from '../lib/page-titles';
import { Button, Icon, Notice, SearchField, SelectField } from '../ui/controls';
import { DataTable } from '../ui/data';
import { Editor, type Target } from './Editor';
import {
  list,
  policies,
  taxonomy,
  message,
  type Product,
  type Section,
  type Taxonomy,
  type Unit,
  type Category,
} from './model';
import './catalog.css';
import { useSearchIntent } from '../search/intent';
import { exportToCsv } from '../export';

const sections = { products: 'الأصناف', categories: 'التصنيفات', units: 'الوحدات' };
const actions = { products: 'إضافة صنف', categories: 'إضافة تصنيف', units: 'إضافة وحدة' };
const badge = (active: boolean) => (
  <span className={'status-badge cat-badge ' + (active ? 'active' : 'inactive')}>{active ? 'نشط' : 'موقوف'}</span>
);
const pageSize = 12;
export function Catalog({ workspace, branchId }: { workspace: Workspace; branchId: string }) {
  const access = {
    manage: workspace.canAddProduct,
    price: workspace.canPrice,
    branchId,
    branchName: workspace.branches.find((b) => b.id === branchId)?.name ?? '',
  };
  const [section, setSection] = useState<Section>('products');
  const [tax, setTax] = useState<Taxonomy>();
  const [rows, setRows] = useState<Product[]>([]);
  const [query, setQuery] = useSearchIntent('/app/catalog', workspace.viewerId, branchId);
  const [category, setCategory] = useState('');
  const [active, setActive] = useState('');
  const [cursors, setCursors] = useState<string[]>([]);
  const [more, setMore] = useState(false);
  const [target, setTarget] = useState<Target | undefined>(
    access.manage && location.hash === '#new' ? { kind: 'products' } : undefined,
  );
  const [version, reload] = useState(0);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [barcode, setBarcode] = useState('');
  const [finding, setFinding] = useState(false);
  const [missing, setMissing] = useState('');
  useEffect(() => {
    document.title = pageTitleForPath(location.pathname);
  }, []);
  useEffect(() => {
    let current = true;
    setError('');
    if (section !== 'products') {
      setBusy(false);
      return;
    }
    setBusy(true);
    const timer = setTimeout(async () => {
      try {
        const q = new URLSearchParams({ limit: String(pageSize + 1) });
        if (query.trim()) q.set('search', query.trim());
        if (category) q.set('categoryId', category);
        if (active) q.set('active', active);
        if (cursors.length) q.set('afterSku', cursors[cursors.length - 1] ?? '');
        const result = list.parse(await api.request('/catalog/products?' + q));
        if (result.branchId !== branchId) throw new Error('تغيّر الفرع. أعد تحميل الصفحة.');
        if (current) {
          setRows(result.products.slice(0, pageSize));
          setMore(result.products.length > pageSize);
        }
      } catch (e) {
        if (current) setError(message(e));
      } finally {
        if (current) setBusy(false);
      }
    }, 200);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [section, branchId, query, category, active, cursors, version]);
  const [taxError, setTaxError] = useState('');
  useEffect(() => {
    let current = true;
    setTaxError('');
    taxonomy()
      .then((t) => {
        if (current) setTax(t);
      })
      .catch((e) => {
        if (current) setTaxError(message(e));
      });
    return () => {
      current = false;
    };
  }, [version]);
  async function find() {
    if (!barcode.trim() || finding) return;
    setFinding(true);
    setMissing('');
    try {
      const result = await api.request('/catalog/barcodes/' + encodeURIComponent(barcode.trim()));
      const id = z
        .object({ barcode: z.object({ product: z.object({ id: z.string() }) }) })
        .parse(result).barcode.product.id;
      setTarget((current) => current ?? { kind: 'products', id });
      setBarcode('');
    } catch (e) {
      setMissing(message(e));
    } finally {
      setFinding(false);
    }
  }
  const categoryName = (id: string | null) => tax?.categories.find((c) => c.id === id)?.name ?? '—';
  const filter = (row: Unit | Category) =>
    (!active || row.isActive === (active === '1')) &&
    [row.name, row.code].some((v) => v.toLowerCase().includes(query.trim().toLowerCase()));
  const edit = (row: Unit | Category) =>
    access.manage ? (
      <Button
        className="quiet"
        icon="edit"
        onClick={() => setTarget('symbol' in row ? { kind: 'units', row } : { kind: 'categories', row })}
      >
        {row.isActive ? 'تعديل' : 'تفعيل'}
      </Button>
    ) : (
      badge(row.isActive)
    );
  return (
    <div className="catalog ui-page-grid">
      <div className="cat-title">
        <div>
          <h1>دليل الأصناف</h1>
          <small className="ui-page-meta">
            <Icon name="pin" />
            {access.branchName}
          </small>
        </div>
        <div className="export-print-toolbar">
          <Button
            className="quiet"
            icon="download"
            disabled={!tax || !!taxError || busy}
            onClick={() => {
              if (!tax) return;
              const today = new Date().toISOString().slice(0, 10);
              if (section === 'products') {
                exportToCsv({
                  title: '\u062F\u0644\u064A\u0644 \u0627\u0644\u0623\u0635\u0646\u0627\u0641',
                  metadata: [{ label: '\u0627\u0644\u0641\u0631\u0639', value: access.branchName }],
                  columns: ['\u0627\u0644\u0631\u0645\u0632', '\u0627\u0644\u0635\u0646\u0641', '\u0627\u0644\u062A\u0635\u0646\u064A\u0641', '\u0627\u0644\u0648\u062D\u062F\u0629', '\u0627\u0644\u062A\u062A\u0628\u0639', '\u0627\u0644\u0648\u0635\u0641\u0629', '\u0627\u0644\u062D\u0627\u0644\u0629'],
                  rows: rows.map((r) => [r.sku, r.name, categoryName(r.categoryId), tax.units.find((u) => u.id === r.baseUnitId)?.name ?? '\u2014', policies[r.trackingPolicy], r.requiresPrescription ? '\u0645\u0637\u0644\u0648\u0628\u0629' : '\u063A\u064A\u0631 \u0645\u0637\u0644\u0648\u0628\u0629', r.isActive ? '\u0646\u0634\u0637' : '\u0645\u0648\u0642\u0648\u0641']),
                }, '\u062F\u0644\u064A\u0644_\u0627\u0644\u0623\u0635\u0646\u0627\u0641', access.branchName, today);
              } else if (section === 'categories') {
                const cats = tax.categories.filter((r) => (!active || r.isActive === (active === '1')) && [r.name, r.code].some((v) => v.toLowerCase().includes(query.trim().toLowerCase())));
                exportToCsv({
                  title: '\u0627\u0644\u062A\u0635\u0646\u064A\u0641\u0627\u062A',
                  metadata: [{ label: '\u0627\u0644\u0641\u0631\u0639', value: access.branchName }],
                  columns: ['\u0627\u0644\u0631\u0645\u0632', '\u0627\u0644\u062A\u0635\u0646\u064A\u0641', '\u0627\u0644\u0623\u0628', '\u0627\u0644\u062D\u0627\u0644\u0629'],
                  rows: cats.map((r) => [r.code, r.name, categoryName(r.parentId), r.isActive ? '\u0646\u0634\u0637' : '\u0645\u0648\u0642\u0648\u0641']),
                }, '\u0627\u0644\u062A\u0635\u0646\u064A\u0641\u0627\u062A', access.branchName, today);
              } else {
                const units = tax.units.filter((r) => (!active || r.isActive === (active === '1')) && [r.name, r.code].some((v) => v.toLowerCase().includes(query.trim().toLowerCase())));
                exportToCsv({
                  title: '\u0627\u0644\u0648\u062D\u062F\u0627\u062A',
                  metadata: [{ label: '\u0627\u0644\u0641\u0631\u0639', value: access.branchName }],
                  columns: ['\u0627\u0644\u0631\u0645\u0632', '\u0627\u0644\u0648\u062D\u062F\u0629', '\u0627\u0644\u0631\u0645\u0632 \u0627\u0644\u0645\u062E\u062A\u0635\u0631', '\u062F\u0642\u0629 \u0627\u0644\u0643\u0645\u064A\u0629', '\u0627\u0644\u062D\u0627\u0644\u0629'],
                  rows: units.map((r) => [r.code, r.name, r.symbol ?? '\u2014', r.precisionPolicy === 'integer' ? '\u0635\u062D\u064A\u062D\u0629' : '\u0639\u0634\u0631\u064A\u0629', r.isActive ? '\u0646\u0634\u0637' : '\u0645\u0648\u0642\u0648\u0641']),
                }, '\u0627\u0644\u0648\u062D\u062F\u0627\u062A', access.branchName, today);
              }
            }}
          >
            تصدير Excel / CSV
          </Button>
        </div>
        {access.manage && (
          <Button
            icon="plus"
            disabled={!tax || !!taxError || finding}
            onClick={() => setTarget({ kind: section })}
          >
            {actions[section]}
          </Button>
        )}
      </div>
      <section className="panel">
        <div className="cat-tabs ui-tabs">
          {(Object.keys(sections) as Section[]).map((k) => (
            <button
              key={k}
              disabled={finding}
              aria-pressed={section === k}
              onClick={() => {
                setSection(k);
                setCursors([]);
                setQuery('');
                setCategory('');
                setActive('');
                setMissing('');
                setSaved(false);
              }}
            >
              <Icon name={k === 'products' ? 'pill' : k === 'categories' ? 'dashboard' : 'inventory'} />
              {sections[k]}
            </button>
          ))}
        </div>
        <div className="cat-tools">
          <SearchField
            label="بحث في الدليل"
            placeholder={section === 'products' ? 'الاسم أو الاسم العلمي أو الرمز' : 'الاسم أو الرمز'}
            value={query}
            onChange={(v) => {
              setQuery(v);
              setCursors([]);
            }}
          />
          {section === 'products' && (
            <SelectField
              label="تصفية بالتصنيف"
              options={[
                { label: 'كل التصنيفات', value: '' },
                ...(tax?.categories ?? []).map((c) => ({ label: c.name, value: c.id })),
              ]}
              value={category}
              onChange={(v) => {
                setCategory(v);
                setCursors([]);
              }}
            />
          )}
          <SelectField
            label="تصفية بالحالة"
            value={active}
            options={[
              { label: 'كل الحالات', value: '' },
              { label: 'نشط', value: '1' },
              { label: 'موقوف', value: '0' },
            ]}
            onChange={(v) => {
              setActive(v);
              setCursors([]);
            }}
          />
          {section === 'products' && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void find();
              }}
            >
              <input
                disabled={finding}
                aria-label="الباركود"
                maxLength={128}
                placeholder="أدخل الباركود"
                value={barcode}
                onChange={(e) => {
                  setBarcode(e.target.value);
                  setMissing('');
                }}
                required
              />
              <Button type="submit" icon="search" aria-label="بحث بالباركود" disabled={finding} />
            </form>
          )}
        </div>
        {missing && <Notice kind="error">{missing}</Notice>}
        {saved && !target && <Notice kind="success">تم الحفظ بنجاح.</Notice>}
        {taxError || error ? (
          <Notice kind="error">
            {taxError || error}
            <Button onClick={() => location.reload()}>إعادة التحميل</Button>
          </Notice>
        ) : !tax || busy ? (
          <Notice kind="loading">تحميل الدليل…</Notice>
        ) : section === 'products' ? (
          <>
            <DataTable
              label="الأصناف"
              rows={rows}
              rowKey={(r) => r.id}
              empty="لا توجد أصناف مطابقة."
              columns={[
                {
                  label: 'الصنف',
                  cell: (r) => (
                    <button
                      className="cat-item"
                      onClick={() => setTarget({ kind: 'products', id: r.id })}
                    >
                      <span>
                        <Icon name="pill" />
                      </span>
                      <div>
                        {r.name}
                        <small>
                          <bdi>{r.sku}</bdi>
                          {r.genericName && ' · ' + r.genericName}
                        </small>
                      </div>
                    </button>
                  ),
                },
                { label: 'التصنيف', cell: (r) => categoryName(r.categoryId) },
                {
                  label: 'الوحدة الأساسية',
                  cell: (r) => tax.units.find((u) => u.id === r.baseUnitId)?.name ?? '—',
                },
                { label: 'التتبع', cell: (r) => policies[r.trackingPolicy] },
                { label: 'الوصفة', cell: (r) => (r.requiresPrescription ? 'مطلوبة' : 'غير مطلوبة') },
                { label: 'الحالة', cell: (r) => badge(r.isActive) },
                {
                  label: 'الإجراء',
                  cell: (r) => (
                    <Button className="quiet cat-details-btn" onClick={() => setTarget({ kind: 'products', id: r.id })}>
                      التفاصيل
                    </Button>
                  ),
                },
              ]}
            />
            {(more || !!cursors.length) && (
              <div className="ui-pages">
                <Button
                  className="quiet"
                  disabled={!cursors.length}
                  onClick={() => setCursors(cursors.slice(0, -1))}
                >
                  السابق
                </Button>
                صفحة {cursors.length + 1}
                <Button
                  className="quiet"
                  disabled={!more}
                  onClick={() => setCursors([...cursors, rows[rows.length - 1]?.sku ?? ''])}
                >
                  التالي
                </Button>
              </div>
            )}
          </>
        ) : section === 'categories' ? (
          <DataTable
            label="التصنيفات"
            rows={tax.categories.filter(filter)}
            rowKey={(r) => r.id}
            empty="لا توجد تصنيفات مطابقة."
            columns={[
              {
                label: 'التصنيف',
                cell: (r) => (
                  <>
                    {r.name}
                    <small>{r.code}</small>
                  </>
                ),
              },
              { label: 'التصنيف الأب', cell: (r) => categoryName(r.parentId) },
              { label: 'التتبع', cell: (r) => policies[r.trackingPolicy] },
              { label: 'الحالة', cell: (r) => badge(r.isActive) },
              ...(access.manage ? [{ label: 'الإجراء', cell: edit }] : []),
            ]}
          />
        ) : (
          <DataTable
            label="الوحدات"
            rows={tax.units.filter(filter)}
            rowKey={(r) => r.id}
            empty="لا توجد وحدات مطابقة."
            columns={[
              {
                label: 'الوحدة',
                cell: (r) => (
                  <>
                    {r.name}
                    <small>{r.code}</small>
                  </>
                ),
              },
              { label: 'الرمز', cell: (r) => r.symbol ?? '—' },
              {
                label: 'دقة الكمية',
                cell: (r) => (r.precisionPolicy === 'integer' ? 'صحيحة' : 'عشرية'),
              },
              { label: 'الحالة', cell: (r) => badge(r.isActive) },
              ...(access.manage ? [{ label: 'الإجراء', cell: edit }] : []),
            ]}
          />
        )}
      </section>
      <footer>
<a href="/app/dashboard">لوحة الإدارة</a>
      </footer>
      {target && tax && (
        <Editor
          target={target}
          tax={tax}
          access={access}
          close={() => {
            setTarget(undefined);
            if (location.hash === '#new') history.replaceState(null, '', location.pathname);
          }}
          saved={() => {
            setSaved(true);
            setCursors([]);
            reload((n) => n + 1);
          }}
        />
      )}
    </div>
  );
}
