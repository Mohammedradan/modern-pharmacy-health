import { useEffect, useId, useMemo, useState, type FormEvent } from 'react';
import { Button, Icon, Notice, SearchField, SelectField } from '../ui/controls';
import { DataTable, Pagination, type Column } from '../ui/data';
import { DialogActions, DialogCancel, DialogFrame } from '../ui/dialog';
import { writer } from '../command';
import { isApiError } from '../lib/errors';
import {
  type Balance,
  type Batch,
  type History,
  type LocationKind,
  type ProductBatch,
  type Stock,
  batchesFor,
  createdLocationResponse,
  fmt,
  locationKinds,
  locationPlan,
  message,
  movements,
  readStock,
  scaledCost,
  types,
  useNarrow,
} from './model';
import { MovementDialog, type Action } from './MovementDialog';
import { formatArabicCount, formatDateTime } from '../lib/formatters';
import { pageTitleForPath } from '../lib/page-titles';
import { PrintShell, PrintHeader, PrintFooter, PrintMetaGrid, PrintTable, PrintSignatures, usePrintJob } from '../print';
import { exportToCsv, ExportPrintToolbar } from '../export';
import './inventory.css';

const tabs = { balances: 'الأرصدة', batches: 'الدفعات', alerts: 'التنبيهات', movements: 'الحركات' };
type Tab = keyof typeof tabs;
const states = { active: 'نشط', expired: 'منتهي', blocked: 'محظور', quarantine: 'حجر' };
const alertLabels = { lowStock: 'مخزون منخفض', nearExpiry: 'قريب الانتهاء' };
/** Orange for low stock and near expiry; red once nothing is left. */
const alertState = (kind: keyof typeof alertLabels, quantity: number | string) =>
  kind === 'lowStock' && Number(quantity) <= 0
    ? { tone: 'outOfStock', label: 'نفد المخزون' }
    : { tone: kind, label: alertLabels[kind] };
const options = (label: string, items: Record<string, string>) => [
  { value: '', label },
  ...Object.entries(items).map(([value, label]) => ({ value, label })),
];
function stateOf(row: Balance | Batch) {
  return row.is_expired ? 'expired' : 'batch_status' in row ? row.batch_status : row.status;
}
function expiryDays(asOf: string, expiry: string) {
  const start = Date.parse(asOf.slice(0, 10) + 'T00:00:00.000Z');
  const end = Date.parse(expiry + 'T00:00:00.000Z');
  return Number.isFinite(start) && Number.isFinite(end) ? Math.floor((end - start) / 86400000) : null;
}
function expiryDaysLabel(days: number) {
  return formatArabicCount(days, {
    zero: 'اليوم',
    one: 'يوم واحد',
    two: 'يومان',
    few: '{count} أيام',
    many: '{count} يومًا',
    other: '{count} يومًا',
  });
}
function expiryBatchCount(count: number) {
  return formatArabicCount(count, {
    zero: 'لا توجد دفعات خلال 90 يومًا',
    one: 'دفعة واحدة خلال 90 يومًا',
    two: 'دفعتان خلال 90 يومًا',
    few: '{count} دفعات خلال 90 يومًا',
    many: '{count} دفعة خلال 90 يومًا',
    other: '{count} دفعة خلال 90 يومًا',
  });
}
function ExpiryRadar({ batches, asOf, onOpen }: { batches: Batch[]; asOf: string; onOpen: (sku: string) => void }) {
  const eligible = batches.flatMap((batch) => {
    const days = batch.expiry_date ? expiryDays(asOf, batch.expiry_date) : null;
    if (batch.status !== 'active' || days === null || days < 0 || BigInt(batch.available_base) <= 0n || days > 90) return [];
    return [{ batch, days }];
  });
  const ranges = [
    { key: 'urgent', label: 'خلال 30 يومًا', min: 0, max: 30 },
    { key: 'soon', label: '31–60 يومًا', min: 31, max: 60 },
    { key: 'planned', label: '61–90 يومًا', min: 61, max: 90 },
  ] as const;
  return (
    <section className="stock-expiry-radar" aria-labelledby="stock-expiry-title">
      <div className="stock-expiry-heading">
        <div><h2 id="stock-expiry-title">رادار الصلاحية</h2><p>دفعات نشطة ذات كمية متاحة، مرتبة حسب أقرب تاريخ انتهاء.</p></div>
        <span>{expiryBatchCount(eligible.length)}</span>
      </div>
      <div className="stock-expiry-grid">
        {ranges.map((range) => {
          const rows = eligible.filter(({ days }) => days >= range.min && days <= range.max).sort((a, b) => a.days - b.days || a.batch.product_name.localeCompare(b.batch.product_name, 'ar'));
          return (
            <div className={'stock-expiry-range ' + range.key} key={range.key}>
              <div className="stock-expiry-range-head"><strong>{range.label}</strong><bdi>{rows.length}</bdi></div>
              {rows.length ? (
                <ul>{rows.slice(0, 4).map(({ batch, days }) => (
                  <li key={batch.id}><button type="button" onClick={() => onOpen(batch.sku)}>
                    <span>
                      {batch.product_name}
                      <small><bdi>{batch.batch_number ?? 'بلا رقم'} · {batch.expiry_date}</bdi></small>
                      <small>المتاح: <bdi>{fmt(batch.available_base)} {batch.unit}</bdi></small>
                    </span>
                    <b>{expiryDaysLabel(days)}</b>
                  </button></li>
                ))}{rows.length > 4 && <li className="stock-expiry-more">و{rows.length - 4} دفعات أخرى</li>}</ul>
              ) : <p className="stock-expiry-empty">لا توجد دفعات في هذه الفترة.</p>}
            </div>
          );
        })}
      </div>
    </section>
  );
}
function Item({ name, sku }: { name: string; sku: string }) {
  return (
    <div className="stock-product">
      <Icon name="pill" />
      <div>
        {name}
        <small>
          <bdi>{sku}</bdi>
        </small>
      </div>
    </div>
  );
}
function Log({
  branchId,
  search,
  location,
  type,
  page,
  setPage,
}: {
  branchId: string;
  search: string;
  location: string;
  type: string;
  page: number;
  setPage: (page: number) => void;
}) {
  const [history, setHistory] = useState<History>();
  const [error, setError] = useState('');
  useEffect(() => {
    let current = true;
    setHistory(undefined);
    setError('');
    const timer = setTimeout(() => {
      movements(branchId, search, location, type, page)
        .then((value) => {
          if (current) setHistory(value);
        })
        .catch((e) => {
          if (current) setError(message(e));
        });
    }, 200);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [branchId, search, location, type, page]);
  if (error) return <Notice kind="error">{error}</Notice>;
  if (!history) return <Notice kind="loading">تحميل الحركات…</Notice>;
  return (
    <>
      <div className="stock-movement-history">
        <DataTable
          label="بنود الحركات المرحلة"
          rows={history.rows}
          rowKey={(r) => r.id}
          empty="لا توجد حركات مطابقة."
          columns={[
            { label: 'الصنف', cell: (r) => <Item name={r.name} sku={r.sku} /> },
            { label: 'الدفعة', cell: (r) => <bdi>{r.batchNumber ?? '—'}</bdi> },
            {
              label: 'الحركة',
              cell: (r) => (
                <>
                  {types[r.type]}
                  <small>{formatDateTime(r.postedAt)}</small>
                </>
              ),
            },
            { label: 'من', cell: (r) => r.origin ?? '—' },
            { label: 'إلى', cell: (r) => r.destination ?? '—' },
            {
              label: 'الكمية',
              cell: (r) => (
                <b>
                  {fmt(r.quantity)} {r.unit}
                </b>
              ),
            },
            {
              label: 'المرجع',
              cell: (r) => (
                <details>
                  <summary>عرض</summary>
                  <bdi>{r.movementId}</bdi>
                  <small>{r.reason}</small>
                </details>
              ),
            },
          ]}
        />
      </div>
      {(page > 1 || history.hasMore) && (
        <div className="ui-pages">
          <Button disabled={page === 1} className="quiet" onClick={() => setPage(page - 1)}>
            السابق
          </Button>
          صفحة {page}
          <Button disabled={!history.hasMore} className="quiet" onClick={() => setPage(page + 1)}>
            التالي
          </Button>
        </div>
      )}
    </>
  );
}

/**
 * One mounted layout per viewport: the same columns render as a table at 1440
 * and as stacked cards below 820px, never both, so no value is announced twice.
 */
function Records<T>({
  narrow,
  label,
  rows,
  columns,
  rowKey,
  empty,
}: {
  narrow: boolean;
  label: string;
  rows: readonly T[];
  columns: Column<T>[];
  rowKey: (row: T) => string;
  empty: string;
}) {
  if (!rows.length) return <Notice kind="empty">{empty}</Notice>;
  if (!narrow)
    return <DataTable label={label} rows={rows} columns={columns} rowKey={rowKey} empty={empty} />;
  return (
    <ul className="stock-records" aria-label={label}>
      {rows.map((row) => (
        <li key={rowKey(row)}>
          <dl>
            {columns.map((column) => (
              <div key={column.label}>
                <dt>{column.label}</dt>
                <dd>{column.cell(row)}</dd>
              </div>
            ))}
          </dl>
        </li>
      ))}
    </ul>
  );
}

/**
 * The stock-location creation the contract already supports for
 * `inventory.adjust`. The action row sits in the frame footer and the submit
 * button is attached to the form by id, so the dialog never stacks a second one.
 */
function LocationDialog({
  branchId,
  close,
  done,
}: {
  branchId: string;
  close: () => void;
  done: () => void;
}) {
  const formId = useId();
  const [draft, setDraft] = useState({ code: '', name: '', type: 'saleable' as LocationKind });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [write] = useState(() => writer(branchId));
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const plan = locationPlan(draft.type, draft.code, draft.name);
      await write(plan.change, (value) => {
        const { location } = createdLocationResponse.parse(value);
        if (location.branchId !== branchId) throw new Error('تغيّر الفرع النشط. أعد تحميل الصفحة.');
      });
      done();
    } catch (cause) {
      setError(
        isApiError(cause) && cause.status === 409
          ? 'يوجد موقع مخزني بالرمز نفسه في الفرع. اختر رمزًا آخر.'
          : message(cause),
      );
      setBusy(false);
    }
  }
  return (
    <DialogFrame
      className="stock-dialog"
      title="موقع مخزني جديد"
      icon="branches"
      busy={busy}
      onClose={close}
      footer={
        <DialogActions>
          <Button icon="check" type="submit" form={formId} disabled={busy}>
            {busy ? 'جارٍ الحفظ…' : 'إنشاء الموقع'}
          </Button>
          <DialogCancel disabled={busy} />
        </DialogActions>
      }
    >
      <small>الموقع يظهر مباشرة في أرصدة الفرع وقوائم الاستلام والتحويل.</small>
      <form id={formId} onSubmit={submit}>
        <label>
          رمز الموقع
          <input
            name="code"
            required
            maxLength={64}
            dir="ltr"
            value={draft.code}
            onChange={(event) => {
              setError('');
              setDraft({ ...draft, code: event.target.value });
            }}
          />
        </label>
        <label>
          اسم الموقع
          <input
            name="name"
            required
            maxLength={128}
            value={draft.name}
            onChange={(event) => {
              setError('');
              setDraft({ ...draft, name: event.target.value });
            }}
          />
        </label>
        <label>
          نوع الموقع
          <select
            name="type"
            value={draft.type}
            onChange={(event) => {
              setError('');
              setDraft({ ...draft, type: event.target.value as LocationKind });
            }}
          >
            {Object.entries(locationKinds).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {error && <Notice kind="error">{error}</Notice>}
      </form>
    </DialogFrame>
  );
}

/**
 * One read-only panel per opened product: the balances already loaded with the
 * overview, the batch purchase cost in a single `batches?productId=` request,
 * and the existing movement history. Nothing is fetched per row.
 */
function ItemDetail({
  data,
  productId,
  name,
  sku,
  close,
}: {
  data: Stock;
  productId: string;
  name: string;
  sku: string;
  close: () => void;
}) {
  const [batches, setBatches] = useState<ProductBatch[]>();
  const [history, setHistory] = useState<History>();
  const [error, setError] = useState('');
  const branchId = data.branchId;
  useEffect(() => {
    let live = true;
    setBatches(undefined);
    setHistory(undefined);
    setError('');
    Promise.all([batchesFor(productId), movements(branchId, sku, '', '', 1)])
      .then(([rows, log]) => {
        if (!live) return;
        setBatches(rows);
        setHistory(log);
      })
      .catch((cause) => {
        if (live) setError(message(cause));
      });
    return () => {
      live = false;
    };
  }, [branchId, productId, sku]);
  const balances = data.balances.filter((row) => row.product_id === productId);
  return (
    <DialogFrame
      className="stock-dialog stock-detail"
      title="تفاصيل الصنف"
      icon="pill"
      dismissible
      onClose={close}
    >
      <small>
        {name} · <bdi>{sku}</bdi>
      </small>
      {error ? (
        <Notice kind="error">{error}</Notice>
      ) : !batches || !history ? (
        <Notice kind="loading">تحميل تفاصيل الصنف…</Notice>
      ) : (
        <>
          <section className="stock-detail-block">
            <h3>أرصدة المواقع</h3>
            {balances.length ? (
              <ul className="stock-detail-list">
                {balances.map((row) => (
                  <li key={row.batch_id + ':' + row.location_id}>
                    <span>
                      {row.location_name}
                      <small>
                        <bdi>{row.location_code}</bdi>
                      </small>
                    </span>
                    <span className="stock-detail-value">
                      <small>المتاح</small>
                      <b>
                        <bdi>{fmt(row.available_base)}</bdi>
                      </b>
                    </span>
                    <span className={'stock-status ' + stateOf(row)}>{states[stateOf(row)]}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="stock-detail-empty">لا يوجد رصيد لهذا الصنف في مواقع الفرع.</p>
            )}
          </section>
          <section className="stock-detail-block">
            <h3>الدفعات وسعر الشراء</h3>
            <p className="stock-detail-empty">
              سعر الشراء من سجل الدفعة الأصلي للوحدة الأساس، بست خانات عشرية، ولا يُعاد حسابه هنا.
            </p>
            <ul className="stock-detail-list">
              {batches.map((row) => (
                <li key={row.id}>
                  <span>
                    <b>
                      <bdi>{row.batch_number ?? 'بلا رقم'}</bdi>
                    </b>
                    <small>
                      <bdi>{row.expiry_date ?? 'دون تاريخ'}</bdi>
                    </small>
                  </span>
                  <span className="stock-detail-value">
                    <small>المتاح</small>
                    <b>
                      <bdi>{fmt(row.available_base)}</bdi> {row.unit}
                    </b>
                  </span>
                  <span className="stock-detail-value">
                    <small>سعر الشراء</small>
                    <b>
                      <bdi>{scaledCost(row.original_unit_cost_scaled)}</bdi>
                    </b>
                  </span>
                  <span className={'stock-status ' + stateOf(row)}>{states[stateOf(row)]}</span>
                </li>
              ))}
            </ul>
          </section>
          <section className="stock-detail-block">
            <h3>آخر الحركات</h3>
            {history.rows.length ? (
              <ul className="stock-detail-list">
                {history.rows.slice(0, 5).map((row) => (
                  <li key={row.id}>
                    <span>
                      {types[row.type]}
                      <small>{formatDateTime(row.postedAt)}</small>
                    </span>
                    <span className="stock-detail-value">
                      <small>الكمية</small>
                      <b>
                        <bdi>{fmt(row.quantity)}</bdi> {row.unit}
                      </b>
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="stock-detail-empty">لا توجد حركات مسجلة لهذا الصنف.</p>
            )}
          </section>
        </>
      )}
    </DialogFrame>
  );
}

type Props = { branchId: string; branchName: string; canAdjust: boolean };
export function InventoryPage({ branchId, branchName, canAdjust }: Props) {
  const [data, setData] = useState<Stock>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [version, reload] = useState(0);
  const [action, setAction] = useState<Action>();
  const [adding, setAdding] = useState(false);
  const [detail, setDetail] = useState<{ productId: string; name: string; sku: string }>();
  const narrow = useNarrow();
  const [tab, setTab] = useState<Tab>('balances');
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('');
  const [locationId, setLocationId] = useState('');
  const [page, setPage] = useState(1);
  const printJob = usePrintJob();
  const [printing, setPrinting] = useState(false);
  function select(next: Tab, status = '') {
    setTab(next);
    setFilter(status);
    setLocationId('');
    setQuery('');
    setPage(1);
  }
  function readHash() {
    const key = location.hash.slice(1);
    if (key === 'nearExpiry' || key === 'lowStock') select('alerts', key);
    else if (key === 'expired') select('batches', 'expired');
    else select(Object.hasOwn(tabs, key) ? (key as Tab) : 'balances');
  }
  useEffect(() => {
    document.title = pageTitleForPath(location.pathname);
    readHash();
    window.addEventListener('hashchange', readHash);
    return () => window.removeEventListener('hashchange', readHash);
  }, []);
  useEffect(() => {
    let current = true;
    readStock(branchId)
      .then((result) => {
        if (current) setData(result);
      })
      .catch((e) => {
        if (current) setError(message(e));
      });
    return () => {
      current = false;
    };
  }, [branchId, version]);
  function refresh(success: string) {
    setAction(undefined);
    setAdding(false);
    setNotice(success);
    setData(undefined);
    setPage(1);
    setError('');
    reload((n) => n + 1);
  }
  if (error)
    return (
      <Notice kind="error">
        {notice} {error}
        <Button onClick={() => location.reload()}>إعادة التحميل</Button>
      </Notice>
    );
  if (!data) return <Notice kind="loading">{notice} جارٍ تحديث المخزون…</Notice>;
  const search = query.trim().toLowerCase();
  const match = (...values: (string | null)[]) => values.some((v) => v?.toLowerCase().includes(search));
  const byBatch = new Map(data.batches.map((b) => [b.id, b]));
  const stockRows = (tab === 'balances' ? data.balances : data.batches).filter(
    (r) =>
      (!filter || stateOf(r) === filter) &&
      (!locationId || ('location_id' in r && r.location_id === locationId)) &&
      match(
        r.sku,
        r.product_name,
        r.batch_number,
        ...('location_id' in r ? [r.location_name, r.location_code] : []),
      ),
  );
  const alerts = data.alerts.alerts.filter(
    (r) =>
      (!filter || r.kind === filter) &&
      match(r.name, r.sku, r.batchId ? (byBatch.get(r.batchId)?.batch_number ?? null) : null),
  );
  const columns: Column<Balance | Batch>[] = [
    { label: 'الصنف', cell: (r) => <Item name={r.product_name} sku={r.sku} /> },
    {
      label: tab === 'balances' ? 'الموقع' : 'تاريخ الاستلام',
      cell: (r) =>
        'location_id' in r ? (
          <>
            {r.location_name}
            <small>{r.location_code}</small>
          </>
        ) : (
          <bdi>{r.received_at.slice(0, 10)}</bdi>
        ),
    },
    {
      label: 'الدفعة والصلاحية',
      cell: (r) => (
        <>
          <bdi>{r.batch_number ?? 'بلا رقم'}</bdi>
          <small>
            <bdi>{r.expiry_date ?? 'دون تاريخ'}</bdi>
          </small>
        </>
      ),
    },
    {
      label: 'الحالة',
      cell: (r) => <span className={'stock-status ' + stateOf(r)}>{states[stateOf(r)]}</span>,
    },
    {
      label: 'الفعلي',
      cell: (r) => (
        <>
          <bdi>{fmt(r.on_hand_base)}</bdi>
          <small>{'id' in r ? r.unit : byBatch.get(r.batch_id)?.unit}</small>
        </>
      ),
    },
    { label: 'المحجوز', cell: (r) => <bdi>{fmt(r.reserved_base)}</bdi> },
    { label: 'المتاح', cell: (r) => <b className="stock-count"><bdi>{fmt(r.available_base)}</bdi></b> },
    {
      label: 'التفاصيل',
      cell: (r) => (
        <button
          className="stock-link"
          onClick={() => setDetail({ productId: r.product_id, name: r.product_name, sku: r.sku })}
        >
          تفاصيل الصنف
        </button>
      ),
    },
  ];
  if (canAdjust)
    columns.push({
      label: 'الإجراء',
      cell: (r) =>
        'batch_id' in r ? (
          <button
            className="stock-link"
            disabled={BigInt(r.available_base) === 0n || data.locations.length < 2}
            onClick={() => setAction({ op: 'transfer', batchId: r.batch_id, locationId: r.location_id })}
          >
            تحويل
          </button>
        ) : r.status === 'blocked' || r.status === 'active' ? (
          <button
            className="stock-link"
            disabled={r.status === 'blocked' ? r.is_expired : BigInt(r.reserved_base) > 0n}
            onClick={() =>
              setAction({ op: r.status === 'blocked' ? 'unblock' : 'block', batchId: r.id })
            }
          >
            {r.status === 'blocked' ? 'رفع الحظر' : 'حظر'}
          </button>
        ) : (
          '—'
        ),
    });
  const cards = [
    ['balances', 'inventory', 'أرصدة المواقع', data.balances.length],
    ['lowStock', 'warning', 'أصناف منخفضة', data.alerts.lowStock],
    ['nearExpiry', 'calendar', 'دفعات قريبة الانتهاء', data.alerts.nearExpiry],
    ['expired', 'pause', 'دفعات منتهية', data.batches.filter((b) => stateOf(b) === 'expired').length],
  ] as const;
  const count = tab === 'alerts' ? alerts.length : stockRows.length;
  const activeFilters: { key: string; label: string; value: string; clear: () => void }[] = [];
  if (search) activeFilters.push({
    key: 'query',
    label: 'البحث',
    value: query.trim(),
    clear: () => { setQuery(''); setPage(1); },
  });
  if (locationId) {
    const selectedLocation = data.locations.find((item) => item.id === locationId);
    activeFilters.push({
      key: 'location',
      label: 'الموقع',
      value: selectedLocation ? selectedLocation.name + ' · ' + selectedLocation.code : locationId,
      clear: () => { setLocationId(''); setPage(1); },
    });
  }
  if (filter) {
    const selectedFilter = tab === 'alerts'
      ? alertLabels[filter as keyof typeof alertLabels]
      : tab === 'movements'
        ? types[filter as keyof typeof types]
        : states[filter as keyof typeof states];
    activeFilters.push({
      key: 'filter',
      label: tab === 'alerts' ? 'نوع التنبيه' : tab === 'movements' ? 'نوع الحركة' : 'الحالة',
      value: selectedFilter ?? filter,
      clear: () => { setFilter(''); setPage(1); },
    });
  }
  function clearFilters() {
    setQuery('');
    setFilter('');
    setLocationId('');
    setPage(1);
  }
  function qtyOf(r: Balance | Batch): string {
    return fmt(r.available_base);
  }
  function expiryOf(r: Balance | Batch): string {
    return r.expiry_date ?? '\u2014';
  }
  const balancesForPrint = tab === 'balances'
    ? stockRows.map((r) => ({
        sku: r.sku,
        product: r.product_name,
        batch: r.batch_number ?? '\u2014',
        expiry: expiryOf(r),
        bookQuantity: qtyOf(r),
      }))
    : tab === 'batches'
      ? stockRows.map((r) => ({
          sku: r.sku,
          product: r.product_name,
          batch: r.batch_number ?? '\u2014',
          expiry: expiryOf(r),
          bookQuantity: qtyOf(r),
        }))
      : tab === 'alerts'
        ? alerts.map((r) => ({
            sku: r.sku,
            product: r.name,
            batch: r.batchId ? (byBatch.get(r.batchId)?.batch_number ?? '\u2014') : '\u2014',
            expiry: r.expiryDate ?? '\u2014',
            bookQuantity: fmt(r.quantity),
          }))
        : [];

  function exportStockCsv() {
    if (!balancesForPrint.length) return;
    const today = new Date().toISOString().slice(0, 10);
    const tabLabel = tab === 'balances' ? '\u0623\u0631\u0635\u062F\u0629_\u0627\u0644\u0645\u0648\u0627\u0642\u0639' : tab === 'batches' ? '\u0627\u0644\u062F\u0641\u0639\u0627\u062A' : tab === 'alerts' ? '\u0627\u0644\u062A\u0646\u0628\u064A\u0647\u0627\u062A' : '\u0627\u0644\u0645\u062E\u0632\u0648\u0646';
    exportToCsv({
      title: '\u0627\u0644\u0645\u062E\u0632\u0648\u0646 \u0648\u0627\u0644\u062F\u0641\u0639\u0627\u062A',
      metadata: [
        { label: '\u0627\u0644\u0641\u0631\u0639', value: branchName },
        { label: '\u0627\u0644\u0642\u0633\u0645', value: tabs[tab] },
      ],
      columns: ['\u0627\u0644\u0631\u0645\u0632', '\u0627\u0644\u0635\u0646\u0641', '\u0627\u0644\u062F\u0639\u0641\u0629', '\u062A\u0627\u0631\u064A\u062E \u0627\u0644\u0627\u0646\u062A\u0647\u0627\u0621', '\u0627\u0644\u0643\u0645\u064A\u0629'],
      rows: balancesForPrint.map((r) => [r.sku, r.product, r.batch, r.expiry, r.bookQuantity]),
    }, tabLabel, branchName, today);
  }

  function printNow() {
    setPrinting(true);
    window.setTimeout(() => printJob.print('\u0627\u0644\u0645\u062E\u0632\u0648\u0646_' + branchName + '_' + new Date().toISOString().slice(0, 10)), 0);
  }

  return (
    <div className="stock-page ui-page-grid">
      <div className="stock-top">
        <div>
          <h1>المخزون والدفعات</h1>
          <small className="ui-page-meta">
            <Icon name="pin" />
            {branchName} · {formatArabicCount(data.locations.length, { zero: 'لا توجد مواقع نشطة', one: 'موقع نشط واحد', two: 'موقعان نشطان', few: '{count} مواقع نشطة', many: '{count} موقعًا نشطًا', other: '{count} موقع نشط' })}
          </small>
        </div>
        <div className="stock-tools">
          <Button
            icon="refresh"
            className="quiet refresh-control"
            aria-label="تحديث المخزون"
            onClick={() => refresh('')}
          />
          {canAdjust && (
            <>
              <Button
                icon="branches"
                className="quiet"
                disabled={data.locations.length < 2 || !data.balances.length}
                onClick={() => setAction({ op: 'transfer' })}
              >
                تحويل مخزون
              </Button>
              <Button
                icon="clipboard"
                disabled={!data.batches.length || !data.locations.length}
                onClick={() => setAction({ op: 'loss' })}
              >
                تسوية مخزون
              </Button>
            </>
          )}
          <Button
            className="quiet"
            icon="download"
            disabled={!balancesForPrint.length}
            onClick={() => exportStockCsv()}
          >
            تصدير Excel / CSV
          </Button>
          <Button
            className="quiet"
            icon="print"
            disabled={!balancesForPrint.length}
            onClick={() => printNow()}
          >
            طباعة / PDF
          </Button>
        </div>
      </div>
      {notice && <Notice kind="success">{notice}</Notice>}
      {canAdjust && data.locations.length < 2 && (
        <div className="stock-location-hint" role="group" aria-label="إنشاء موقع مخزني">
          <small>
            يلزم موقعان نشطان في الفرع لإجراء تحويل.
            {data.locations.length < 1 && ' لا يوجد موقع نشط بعد؛ أنشئ أول موقع لبدء الاستلام.'}
          </small>
          <Button icon="plus" className="quiet" onClick={() => setAdding(true)}>
            إضافة موقع مخزني
          </Button>
        </div>
      )}
      <div className="stock-cards">
        {cards.map(([key, icon, label, value]) => (
          <button
            key={key}
            onClick={() => {
              if (location.hash === '#' + key) readHash();
              else location.hash = key;
            }}
          >
            <span>
              <Icon name={icon} />
            </span>
            <div>
              {label}
              <strong>{value}</strong>
            </div>
          </button>
        ))}
      </div>
      <ExpiryRadar
        batches={data.batches}
        asOf={data.asOf}
        onOpen={(sku) => {
          history.replaceState(null, '', '#batches');
          setTab('batches');
          setFilter('active');
          setLocationId('');
          setQuery(sku);
          setPage(1);
        }}
      />
      <section className="panel">
        <div className="stock-tabs ui-tabs" role="group" aria-label="أقسام المخزون">
          {(Object.keys(tabs) as Tab[]).map((key) => (
            <button
              key={key}
              aria-pressed={tab === key}
              onClick={() => {
                history.replaceState(null, '', '#' + key);
                select(key);
              }}
            >
              {tabs[key]}
            </button>
          ))}
        </div>
        <div className="stock-filters">
          <SearchField
            label="بحث في المخزون"
            placeholder={tab === 'alerts' ? 'الصنف أو الرمز' : 'ابحث بالصنف أو الرمز أو الدفعة'}
            value={query}
            onChange={(v) => {
              setQuery(v);
              setPage(1);
            }}
          />
          {(tab === 'balances' || tab === 'movements') && (
            <SelectField
              label="موقع التخزين"
              options={[
                { value: '', label: 'كل المواقع' },
                ...data.locations.map((l) => ({ value: l.id, label: l.name + ' · ' + l.code })),
              ]}
              value={locationId}
              onChange={(v) => {
                setLocationId(v);
                setPage(1);
              }}
            />
          )}
          <SelectField
            label="نوع السجل"
            value={filter}
            options={
              tab === 'alerts'
                ? options('كل التنبيهات', alertLabels)
                : tab === 'movements'
                  ? options('كل الحركات', types)
                  : options('كل الحالات', states)
            }
            onChange={(v) => {
              setFilter(v);
              setPage(1);
            }}
          />
        </div>
        <section className="stock-active-filters" aria-label="الفلاتر المطبقة">
          <div className="stock-active-filter-list">
            {activeFilters.length ? activeFilters.map((item) => (
              <button
                key={item.key}
                type="button"
                className="stock-filter-chip"
                aria-label={'إزالة فلتر ' + item.label}
                onClick={item.clear}
              >
                <span>{item.label}: <bdi>{item.value}</bdi></span>
                <Icon name="close" />
              </button>
            )) : <span className="stock-no-filters">لا توجد فلاتر مطبقة</span>}
          </div>
          {activeFilters.length > 0 && (
            <Button className="quiet stock-clear-filters" onClick={clearFilters}>
              مسح الفلاتر
            </Button>
          )}
        </section>
        <small className="stock-hint">
          {tab === 'alerts'
            ? `تنبيهات مواقع البيع · حد النقص ${data.alerts.lowStockBase} وحدة أساسية · قرب الانتهاء خلال ${data.alerts.expiryDays} يومًا`
            : tab === 'movements'
              ? 'بنود الحركات المرحلة من الأحدث إلى الأقدم'
              : `${count} سجل · المتاح هو الفعلي ناقص المحجوز، ولا يعني صلاحية البيع.`}
        </small>
        {tab === 'movements' ? (
          <Log
            branchId={branchId}
            location={locationId}
            type={filter}
            search={query}
            page={page}
            setPage={setPage}
          />
        ) : (
          <>
            {tab === 'alerts' ? (
              <Records
                narrow={narrow}
                label="التنبيهات"
                rows={alerts.slice((page - 1) * 12, page * 12)}
                rowKey={(r) => r.kind + ':' + (r.batchId ?? r.sku)}
                empty="لا توجد تنبيهات مطابقة."
                columns={[
                  { label: 'الصنف', cell: (r) => <Item name={r.name} sku={r.sku} /> },
                  {
                    label: 'التنبيه',
                    cell: (r) => {
                      const state = alertState(r.kind, r.quantity);
                      return <span className={'stock-status ' + state.tone}>{state.label}</span>;
                    },
                  },
                  {
                    label: 'الدفعة والصلاحية',
                    cell: (r) => (
                      <>
                        <bdi>{r.batchId ? byBatch.get(r.batchId)?.batch_number : '—'}</bdi>
                        <small>
                          <bdi>{r.expiryDate}</bdi>
                        </small>
                      </>
                    ),
                  },
                  { label: 'الكمية', cell: (r) => `${fmt(r.quantity)} ${r.unit}` },
                  {
                    label: 'عرض',
                    cell: (r) => (
                      <button
                        className="stock-link"
                        onClick={() => {
                          const next = r.kind === 'nearExpiry' ? 'batches' : 'balances';
                          history.replaceState(null, '', '#' + next);
                          select(next);
                          setQuery(r.sku);
                        }}
                      >
                        التفاصيل
                      </button>
                    ),
                  },
                ]}
              />
            ) : (
              <Records
                narrow={narrow}
                label={tabs[tab]}
                rows={stockRows.slice((page - 1) * 12, page * 12)}
                rowKey={(r) => ('id' in r ? r.id : r.batch_id + ':' + r.location_id)}
                columns={columns}
                empty="لا توجد سجلات مطابقة."
              />
            )}
            <Pagination page={page} pages={Math.ceil(count / 12)} onChange={setPage} />
          </>
        )}
      </section>
      {adding && canAdjust && (
        <LocationDialog
          branchId={branchId}
          close={() => setAdding(false)}
          done={() => refresh('تم إنشاء الموقع المخزني.')}
        />
      )}
      {detail && (
        <ItemDetail
          data={data}
          productId={detail.productId}
          name={detail.name}
          sku={detail.sku}
          close={() => setDetail(undefined)}
        />
      )}
      {action && canAdjust && (
        <MovementDialog
          action={action}
          branchName={branchName}
          data={data}
          close={() => setAction(undefined)}
          refresh={refresh}
        />
      )}
      {printing && (
      <PrintShell ref={printJob.ref} size="a4-portrait" draft>
        <PrintHeader
          identity={{ branchName }}
          title={'\u0643\u0634\u0641 \u0627\u0644\u062C\u0631\u062F \u0627\u0644\u0645\u062E\u0632\u0646\u064A'}
          date={new Date().toISOString().slice(0, 10)}
          draft
        />
        <PrintMetaGrid items={[
          { label: '\u0627\u0644\u0641\u0631\u0639', value: branchName },
          { label: '\u0627\u0644\u0642\u0633\u0645', value: tabs[tab] },
          { label: '\u062A\u0627\u0631\u064A\u062E \u0627\u0644\u062C\u0631\u062F', value: new Date().toISOString().slice(0, 10) },
        ]} />
        <PrintTable
          caption={'\u0643\u0634\u0641 \u0627\u0644\u062C\u0631\u062F \u0627\u0644\u0645\u062E\u0632\u0646\u064A'}
          columns={[
            { header: '\u0627\u0644\u0631\u0645\u0632' },
            { header: '\u0627\u0644\u0635\u0646\u0641' },
            { header: '\u0627\u0644\u062F\u0639\u0641\u0629' },
            { header: '\u062A\u0627\u0631\u064A\u062E \u0627\u0644\u0627\u0646\u062A\u0647\u0627\u0621' },
            { header: '\u0627\u0644\u0643\u0645\u064A\u0629 \u0627\u0644\u062F\u0641\u062A\u0631\u064A\u0629', align: 'end', numeric: true },
            { header: '\u0627\u0644\u062C\u0631\u062F \u0627\u0644\u0641\u0639\u0644\u064A', align: 'end', numeric: true },
            { header: '\u0627\u0644\u0641\u0631\u0642', align: 'end', numeric: true },
          ]}
          rows={balancesForPrint.map((r) => [r.sku, r.product, r.batch, r.expiry, r.bookQuantity, '', ''])}
        />
        <PrintSignatures labels={['\u0645\u062F\u064A\u0631 \u0627\u0644\u0645\u062E\u0632\u0646', '\u0645\u062D\u0627\u0633\u0628 \u0627\u0644\u0645\u062E\u0632\u0648\u0646', '\u0645\u062F\u064A\u0631 \u0627\u0644\u0635\u064A\u062F\u0644\u064A\u0629']} />
        <PrintFooter identity={{ branchName }} note={'\u0643\u0634\u0641 \u062C\u0631\u062F \u0645\u062E\u0632\u0646\u064A \u2014 ' + branchName} />
      </PrintShell>
      )}
    </div>
  );
}
