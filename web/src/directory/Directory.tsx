import { useEffect, useState, useRef } from 'react';
import { pageTitleForPath } from '../lib/page-titles';
import { Button, Icon, Notice, SearchField, SelectField } from '../ui/controls';
import { DataTable, Pagination } from '../ui/data';
import {
  access,
  customerList,
  date,
  exportCustomers,
  labels,
  message,
  setCustomerActive,
  supplierList,
  type Customer,
  type Mode,
  type RecordRow,
} from './model';
import { RecordDialog } from './RecordDialog';
import './directory.css';
import { useSearchIntent } from '../search/intent';
import { PrintShell, PrintHeader, PrintFooter, PrintMetaGrid, PrintTable, usePrintJob } from '../print';
import { exportToCsv } from '../export';

type Props = { viewerId: string; mode: Mode; branchId: string; branchName: string; purchasing: boolean; canResetPassword: boolean };
function useRead<T>(load: () => Promise<T>, deps: unknown[], delay = 0) {
  const [state, set] = useState<{ deps: unknown[]; data?: T; error?: string }>({ deps: [] });
  useEffect(() => {
    let live = true;
    const timer = setTimeout(
      () =>
        load()
          .then((data) => {
            if (live) set({ deps, data });
          })
          .catch((e) => {
            if (live) set({ deps, error: message(e) });
          }),
      delay,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, deps);
  // Never expose previous rows or write controls while a new filter or refresh is loading.
  return deps.every((dep, i) => Object.is(state.deps[i], dep))
    ? state
    : { data: undefined, error: undefined };
}
export function Directory({ viewerId, mode, branchId, branchName, purchasing, canResetPassword }: Props) {
  const clients = mode === 'customers',
    title = clients ? 'حسابات العملاء' : 'دليل الموردين';
  const [query, search] = useSearchIntent('/app/' + mode, viewerId, branchId),
    [filter, select] = useState(''),
    [cursors, setCursors] = useState(['']),
    [page, setPage] = useState(1),
    [version, reload] = useState(0),
    [notice, say] = useState(''),
    [editing, open] = useState<RecordRow | 'new'>();
  const [exporting, setExporting] = useState(false),
    [exportError, setExportError] = useState('');
  // A suspended row can be reactivated in place; a pending row has no login yet,
  // so it opens the activation flow that issues the one-time enrollment link.
  const [confirming, confirm] = useState<string>(),
    [activating, activating_] = useState<string>(),
    [patched, patch] = useState<Record<string, { from: Customer['status']; to: Customer['status'] }>>({}),
    [activationError, activationFailed] = useState(''),
    [intent, setIntent] = useState<'activate' | undefined>(undefined);
  const download = useRef<AbortController | null>(null);
  useEffect(() => {
    document.title = pageTitleForPath(location.pathname);
    return () => download.current?.abort();
  }, [title]);
  const permissions = useRead(
    () => (clients ? access(branchId) : Promise.resolve(null)),
    [branchId, version],
  );
  const suppliers = useRead(
    () => (clients ? Promise.resolve(null) : supplierList(branchId)),
    [branchId, version],
  );
  const cursor = cursors.at(-1) ?? '';
  const list = useRead(
    () =>
      clients && permissions.data
        ? customerList(branchId, query, filter, cursor)
        : Promise.resolve(null),
    [branchId, permissions.data, query, filter, cursor],
    220,
  );
  const branch = permissions.data?.current,
    vendors = suppliers.data,
    canCreate = clients ? branch?.canCreate : vendors?.canManage;
  const error = permissions.error || suppliers.error || list.error;
  function reset() {
    setPage(1);
    setCursors(['']);
    say('');
  }
  function refresh(text = '') {
    reset();
    open(undefined);
    say(text);
    reload((n) => n + 1);
  }
  const rows = vendors?.suppliers ?? [],
    active = rows.filter((s) => s.isActive).length;
  const matches = rows.filter(
    (s) =>
      (!filter || s.isActive === (filter === 'active')) &&
      [s.name, s.code, s.phone, s.address, s.email, s.taxNumber].some((v) =>
        v?.toLowerCase().includes(query.trim().toLowerCase()),
      ),
  );
  // Suspended → active is the only in-place transition; the list rows and the
  // KPI counts follow the server's answer without a second read.
  const visible = (list.data?.customers ?? []).flatMap((customer) => {
    const status = patched[customer.id]?.to ?? customer.status;
    if (filter && status !== filter) return [];
    return [{ ...customer, status }];
  });
  type Counter = 'active' | 'suspended' | 'pending';
  const counter = (status: Customer['status']): Counter => (status === 'unlinked' ? 'pending' : status);
  const stats = list.data?.stats
    ? Object.values(patched).reduce(
        (counts, change) => {
          // Only the three counters the directory publishes move with the row.
          const from = counter(change.from);
          const to = counter(change.to);
          return {
            ...counts,
            [from]: Math.max(0, counts[from] - 1),
            [to]: counts[to] + 1,
          };
        },
        { ...list.data.stats },
      )
    : undefined;
  async function reactivate(customer: Customer) {
    if (activating) return;
    activating_(customer.id);
    activationFailed('');
    try {
      // Suspended customers keep their login, so the status endpoint is the
      // correct path (it needs `users.account.manage`, like this button).
      await setCustomerActive(branchId, customer.id, true);
      patch((current) => ({ ...current, [customer.id]: { from: customer.status, to: 'active' } }));
      confirm(undefined);
      say(`تمت إعادة تفعيل حساب «${customer.displayName}».`);
    } catch (e) {
      activationFailed(message(e));
    } finally {
      activating_(undefined);
    }
  }
  const metrics = clients
    ? [
        ['كل العملاء', stats?.total, 'customers', ''],
        ['نشط', stats?.active, 'check', 'active'],
        ['بانتظار التفعيل', stats?.pending, 'lock', 'pending'],
        ['موقوف', stats?.suspended, 'pause', 'suspended'],
      ]
    : [
        ['كل الموردين', rows.length, 'building', ''],
        ['نشط', active, 'check', 'active'],
        ['معطّل', rows.length - active, 'pause', 'suspended'],
      ];
  const busy = clients ? !list.data : !vendors;
  async function downloadAll() {
    const controller = new AbortController();
    download.current = controller;
    setExportError('');
    setExporting(true);
    try {
      await exportCustomers(branchId, query, filter, controller.signal);
    } catch (e) {
      setExportError(message(e));
    } finally {
      setExporting(false);
    }
  }
  const printJob = usePrintJob();
  const [printing, setPrinting] = useState(false);

  function exportSuppliersCsv() {
    if (!rows.length) return;
    const today = new Date().toISOString().slice(0, 10);
    const filtered = matches.length ? matches : rows;
    exportToCsv({
      title: '\u062F\u0644\u064A\u0644 \u0627\u0644\u0645\u0648\u0631\u062F\u064A\u0646',
      metadata: [
        { label: '\u0627\u0644\u0641\u0631\u0639', value: branchName },
      ],
      columns: ['\u0627\u0644\u0631\u0645\u0632', '\u0627\u0644\u0645\u0648\u0631\u062F', '\u0627\u0644\u0647\u0627\u062A\u0641', '\u0627\u0644\u0639\u0646\u0648\u0627\u0646', '\u0627\u0644\u0628\u0631\u064A\u062F', '\u0627\u0644\u0636\u0631\u064A\u0628\u064A', '\u0627\u0644\u062D\u0627\u0644\u0629'],
      rows: filtered.map((s) => [s.code, s.name, s.phone ?? '', s.address ?? '', s.email ?? '', s.taxNumber ?? '', s.isActive ? '\u0646\u0634\u0637' : '\u0645\u0639\u0637\u0644']),
    }, '\u062F\u0644\u064A\u0644_\u0627\u0644\u0645\u0648\u0631\u062F\u064A\u0646', branchName, today);
  }

  function printDirectory() {
    setPrinting(true);
    window.setTimeout(() => {
      if (clients && visible.length) {
        printJob.print('\u062D\u0633\u0627\u0628\u0627\u062A_\u0627\u0644\u0639\u0645\u0644\u0627\u0621_' + branchName + '_' + new Date().toISOString().slice(0, 10));
      } else if (!clients && matches.length) {
        printJob.print('\u062F\u0644\u064A\u0644_\u0627\u0644\u0645\u0648\u0631\u062F\u064A\u0646_' + branchName + '_' + new Date().toISOString().slice(0, 10));
      }
    }, 0);
  }
  return (
    <div className="directory">
      <div className="dir-head">
        <div>
          <h1>{title}</h1>
          <small>
            <Icon name="pin" />
            {branchName}
          </small>
        </div>
        <div className="dir-actions">
          <Button icon="refresh" className="quiet" aria-label="تحديث الدليل" onClick={() => refresh()} />
          {clients ? (
            <Button icon="download" className="quiet" disabled={busy || exporting} onClick={downloadAll}>
              {exporting ? 'جارٍ التصدير…' : 'تصدير Excel / CSV'}
            </Button>
          ) : (
            <Button icon="download" className="quiet" disabled={busy || !rows.length} onClick={exportSuppliersCsv}>
              تصدير Excel / CSV
            </Button>
          )}
          <Button icon="print" className="quiet" disabled={busy} onClick={printDirectory}>
            طباعة / PDF
          </Button>
          {canCreate && (
            <Button icon="plus" onClick={() => open('new')}>
              {clients ? 'إضافة عميل' : 'إضافة مورد'}
            </Button>
          )}
        </div>
      </div>
      {notice && <Notice kind="success">{notice}</Notice>}
      {activationError && (
        <Notice kind="error">
          {activationError}
          <Button className="quiet" onClick={() => activationFailed('')}>
            إغلاق
          </Button>
        </Notice>
      )}
      {exportError && <Notice kind="error">{exportError}</Notice>}
      {clients && filter && (
        <div className="dir-filter-chip">
          <span>تصفية: {metrics.find(([, , , key]) => key === filter)?.[0] ?? filter}</span>
          <button
            type="button"
            aria-label="إزالة تصفية الحالة"
            onClick={() => {
              reset();
              select('');
            }}
          >
            <Icon name="close" />
          </button>
        </div>
      )}
      {(clients ? branch : vendors) && (
        <div className={'dir-metrics ' + mode}>
          {metrics.map(([label, count, icon, key]) => (
            <button
              key={String(key)}
              aria-pressed={filter === key}
              onClick={() => {
                reset();
                select(String(key));
              }}
            >
              <span>
                <Icon name={String(icon)} />
              </span>
              <div>
                {label}
                <strong>{count ?? '—'}</strong>
              </div>
            </button>
          ))}
        </div>
      )}
      <section className="panel">
        <div className="dir-tools">
          <SearchField
            label="بحث في الدليل"
            placeholder={
              clients ? 'الاسم أو الهاتف أو البريد الإلكتروني' : 'اسم المورد أو الرمز أو بيانات الاتصال'
            }
            value={query}
            onChange={(v) => {
              reset();
              search(v);
            }}
          />
          <SelectField
            label="حالة السجل"
            value={filter}
            options={metrics.map(([label, , , key]) => ({
              label: key ? String(label) : 'كل الحالات',
              value: String(key),
            }))}
            onChange={(v) => {
              reset();
              select(v);
            }}
          />
          <Button
            className="quiet"
            onClick={() => {
              reset();
              search('');
              select('');
            }}
          >
            مسح الفلاتر
          </Button>
        </div>
        {error ? (
          <Notice kind="error">
            {error} <Button onClick={() => refresh()}>إعادة المحاولة</Button>
          </Notice>
        ) : busy ? (
          <Notice kind="loading">تحميل السجلات…</Notice>
        ) : clients && list.data ? (
          <>
            <small className="dir-note">
              {list.data.stats.newLast30Days} عميل جديد خلال 30 يومًا · مؤشرات الفرع لا تتأثر بالبحث
            </small>
            <DataTable
              label={title}
              rows={visible}
              rowKey={(c) => c.id}
              empty="لا يوجد عملاء مطابقون."
              columns={[
                {
                  label: 'العميل',
                  cell: (c) => (
                    <div className="dir-person">
                      <span>{c.displayName.trim()[0]}</span>
                      <div>
                        {c.displayName}
                        <small>
                          <bdi dir="ltr">{c.phone}</bdi>
                        </small>
                      </div>
                    </div>
                  ),
                },
                {
                  label: 'الحالة',
                  cell: (c) => <span className={'dir-tag ' + c.status}>{labels[c.status]}</span>,
                },
                {
                  label: 'الطلبات',
                  cell: (c) => (
                    <>
                      {c.orderCount}
                      <small>آخر طلب: {date(c.lastOrderAt)}</small>
                    </>
                  ),
                },
                { label: 'التسجيل', cell: (c) => date(c.createdAt) },
                {
                  label: 'الحساب',
                  cell: (c) => (
                    <span className="dir-row-actions">
                      {c.status === 'pending' && branch ? (
                        // No login exists yet: the only working path issues an
                        // activation link, so the row opens that flow directly.
                        <Button
                          icon="lock"
                          className="quiet"
                          onClick={() => {
                            setIntent('activate');
                            open(c);
                          }}
                        >
                          تفعيل
                        </Button>
                      ) : c.status === 'suspended' && branch?.canManageAccounts ? (
                        confirming === c.id ? (
                          <span
                            className="dir-confirm"
                            role="group"
                            aria-label={`تأكيد إعادة تفعيل ${c.displayName}`}
                          >
                            <small>سيستعيد العميل الدخول والطلب من هذا الفرع.</small>
                            <span className="dir-confirm-actions">
                              <Button disabled={!!activating} onClick={() => void reactivate(c)}>
                                {activating === c.id ? 'جارٍ التفعيل…' : 'تأكيد التفعيل'}
                              </Button>
                              <Button className="quiet" onClick={() => confirm(undefined)}>
                                إلغاء
                              </Button>
                            </span>
                          </span>
                        ) : (
                          <Button icon="check" className="quiet" onClick={() => confirm(c.id)}>
                            إعادة التفعيل
                          </Button>
                        )
                      ) : null}
                      <Button
                        className="quiet"
                        onClick={() => {
                          setIntent(undefined);
                          open(c);
                        }}
                      >
                        التفاصيل
                      </Button>
                    </span>
                  ),
                },
              ]}
            />
            {(cursors.length > 1 || list.data.nextCursor) && (
              <div className="ui-pages">
                <Button
                  className="quiet"
                  disabled={cursors.length === 1}
                  onClick={() => setCursors(cursors.slice(0, -1))}
                >
                  السابق
                </Button>
                صفحة {cursors.length}
                <Button
                  className="quiet"
                  disabled={!list.data.nextCursor}
                  onClick={() => setCursors([...cursors, list.data!.nextCursor!])}
                >
                  التالي
                </Button>
              </div>
            )}
          </>
        ) : (
          <>
            {matches.length ? (
              <div className="dir-grid">
                {matches.slice((page - 1) * 12, page * 12).map((s) => (
                  <article key={s.id}>
                    <div className="dir-person">
                      <span>
                        <Icon name="building" />
                      </span>
                      <div>
                        {s.name}
                        <small>
                          <bdi>{s.code}</bdi>
                        </small>
                      </div>
                    </div>
                    <div className="dir-line">
                      <Icon name="pin" />
                      {s.address || 'لم يحدد العنوان'}
                    </div>
                    <bdi dir="ltr">{s.phone || s.email || '—'}</bdi>
                    <div className="dir-line">
                      <span className={'dir-tag ' + (s.isActive ? 'active' : 'suspended')}>
                        {s.isActive ? 'نشط' : 'معطّل'}
                      </span>
                      <Button className="quiet" onClick={() => open(s)}>
                        التفاصيل
                      </Button>
                    </div>
                  </article>
                ))}
              </div>
            ) : (
              <Notice kind="empty">لا يوجد موردون مطابقون.</Notice>
            )}
            <Pagination page={page} pages={Math.ceil(matches.length / 12)} onChange={setPage} />
          </>
        )}
      </section>
      <footer>
        {!clients && (
          purchasing && <a href="/app/purchasing">المشتريات والفواتير والمدفوعات</a>
        )}
      </footer>
      {editing && (
        <RecordDialog
          mode={mode}
          row={editing === 'new' ? undefined : editing}
          branchId={branchId}
          branchName={branchName}
          branches={permissions.data?.branches ?? []}
          manage={!!(clients ? branch?.canManageAccounts : vendors?.canManage)}
          canLink={!!(clients ? branch : vendors?.canManage)}
          canResetPassword={clients && canResetPassword}
          intent={intent}
          invoices={!!vendors?.canReadInvoices}
          close={() => {
            open(undefined);
            setIntent(undefined);
          }}
          refresh={refresh}
        />
      )}
      {printing && (
      <PrintShell ref={printJob.ref} size="a4-landscape">
        <PrintHeader
          identity={{ branchName }}
          title={title}
          date={new Date().toISOString().slice(0, 10)}
        />
        <PrintMetaGrid items={[
          { label: '\u0627\u0644\u0641\u0631\u0639', value: branchName },
          { label: '\u0639\u062F\u062F \u0627\u0644\u0633\u062C\u0644\u0627\u062A', value: String(clients ? visible.length : matches.length) },
        ]} />
        {clients ? (
          <PrintTable
            caption={title}
            columns={[
              { header: '\u0627\u0644\u0639\u0645\u064A\u0644' },
              { header: '\u0627\u0644\u062D\u0627\u0644\u0629' },
              { header: '\u0627\u0644\u0637\u0644\u0628\u0627\u062A', align: 'end', numeric: true },
              { header: '\u0627\u0644\u062A\u0633\u062C\u064A\u0644' },
            ]}
            rows={visible.map((c) => [c.displayName, labels[c.status], String(c.orderCount), date(c.createdAt)])}
          />
        ) : (
          <PrintTable
            caption={title}
            columns={[
              { header: '\u0627\u0644\u0631\u0645\u0632' },
              { header: '\u0627\u0644\u0645\u0648\u0631\u062F' },
              { header: '\u0627\u0644\u0647\u0627\u062A\u0641' },
              { header: '\u0627\u0644\u0639\u0646\u0648\u0627\u0646' },
              { header: '\u0627\u0644\u062D\u0627\u0644\u0629' },
            ]}
            rows={matches.map((s) => [s.code, s.name, s.phone ?? '\u2014', s.address ?? '\u2014', s.isActive ? '\u0646\u0634\u0637' : '\u0645\u0639\u0637\u0644'])}
          />
        )}
        <PrintFooter identity={{ branchName }} note={title} />
      </PrintShell>
      )}
    </div>
  );
}
