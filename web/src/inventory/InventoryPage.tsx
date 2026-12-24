import { useEffect, useState } from 'react';
import { Button, Icon, Notice, SearchField, SelectField } from '../ui/controls';
import { DataTable, Pagination, type Column } from '../ui/data';
import {
  type Balance,
  type Batch,
  type History,
  type Stock,
  readStock,
  movements,
  fmt,
  types,
  message,
} from './model';
import { MovementDialog, type Action } from './MovementDialog';
import { formatArabicCount, formatDateTime } from '../lib/formatters';
import { pageTitleForPath } from '../lib/page-titles';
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

type Props = { branchId: string; branchName: string; canAdjust: boolean };
export function InventoryPage({ branchId, branchName, canAdjust }: Props) {
  const [data, setData] = useState<Stock>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [version, reload] = useState(0);
  const [action, setAction] = useState<Action>();
  const [tab, setTab] = useState<Tab>('balances');
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('');
  const [locationId, setLocationId] = useState('');
  const [page, setPage] = useState(1);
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
          {fmt(r.on_hand_base)}
          <small>{'id' in r ? r.unit : byBatch.get(r.batch_id)?.unit}</small>
        </>
      ),
    },
    { label: 'المحجوز', cell: (r) => fmt(r.reserved_base) },
    { label: 'المتاح', cell: (r) => <b className="stock-count">{fmt(r.available_base)}</b> },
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
        </div>
      </div>
      {notice && <Notice kind="success">{notice}</Notice>}
      {canAdjust && data.locations.length < 2 && <small>يلزم موقعان نشطان في الفرع لإجراء تحويل.</small>}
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
              <DataTable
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
              <DataTable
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
      {action && canAdjust && (
        <MovementDialog
          action={action}
          branchName={branchName}
          data={data}
          close={() => setAction(undefined)}
          refresh={refresh}
        />
      )}
    </div>
  );
}
