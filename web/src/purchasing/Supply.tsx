import { useEffect, useState } from 'react';
import { Button, Icon, Notice, SearchField, SelectField } from '../ui/controls';
import { DataTable, Pagination, type Column } from '../ui/data';
import {
  load,
  message,
  format,
  moneyText,
  totals,
  sources,
  today,
  draftAge,
  type Data,
  type Mode,
  type Bill,
  type Receipt,
  type Payment,
  type Returned,
} from './model';
import { useNarrow } from '../inventory/model';
import { Editor, type Task } from './Editor';
import { formatDateTime } from '../lib/formatters';
import { pageTitleForPath } from '../lib/page-titles';
import { flushSync } from 'react-dom';
import { printFilename, PurchaseReturn, SupplierPayment, usePrintJob } from '../print';
import './supply.css';
const labels = {
  bills: 'الفواتير',
  payments: 'المدفوعات',
  returns: 'المرتجعات',
  draft: 'المسودات',
  posted: 'السندات المرحّلة',
};
type Tab = keyof typeof labels;
type Props = { mode: Mode; branchId: string; branchName: string; permissions: string[] };
const state = (b: Bill) =>
  !BigInt(b.outstanding_minor) ? 'مسدّدة' : b.due_date && b.due_date < today() ? 'متأخرة' : 'مستحقة';
const price = (b: Bill | Payment | Returned, n: string) => <bdi>{format(b, n)}</bdi>;
const status = (s: string) => (
  <span
    className={
      'status ' +
      (s === 'مسدّدة' || s === 'مرحّل' ? 'delivered' : s === 'متأخرة' ? 'late' : 'under_review')
    }
  >
    {s}
  </span>
);
/**
 * Below 820px the same columns mount as one stacked card per record, so a single
 * layout exists in the DOM at any width and no value is announced twice.
 */
function Cards<T extends { id: string }>({
  name,
  rows,
  columns,
}: {
  name: string;
  rows: T[];
  columns: Column<T>[];
}) {
  if (!rows.length) return <Notice kind="empty">لا توجد سجلات مطابقة.</Notice>;
  return (
    <ul className="su-cards" aria-label={name}>
      {rows.map((row) => (
        <li key={row.id}>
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
function Register<T extends { id: string }>({
  rows,
  columns,
  name,
  narrow,
}: {
  rows: T[];
  columns: Column<T>[];
  name: string;
  narrow: boolean;
}) {
  const [page, set] = useState(1);
  const pages = Math.ceil(rows.length / 10),
    current = Math.min(page, pages || 1),
    visible = rows.slice((current - 1) * 10, current * 10);
  return (
    <>
      {narrow ? (
        <Cards name={name} rows={visible} columns={columns} />
      ) : (
        <DataTable
          label={name}
          empty="لا توجد سجلات مطابقة."
          rows={visible}
          rowKey={(r) => r.id}
          columns={columns}
        />
      )}
      <Pagination page={current} pages={pages} onChange={set} />
    </>
  );
}
export function Supply({ branchId, branchName, permissions, mode }: Props) {
  const receiving = mode === 'receiving',
    can = (p: string) => permissions.includes(p),
    title = receiving ? 'استلام البضائع' : 'المشتريات';
  const tabs: Tab[] = receiving
    ? ['draft', 'posted']
    : (['bills', 'payments', 'returns'] as const).filter((_, i) =>
        can('purchasing.' + ['invoice', 'payment', 'return'][i] + '.read'),
      );
  const [tab, select] = useState<Tab>(() => {
    const first = tabs[0];
    if (!first) throw new Error('لا تتوفر أقسام للمشتريات لهذا الحساب.');
    return first;
  }),
    [query, search] = useState(''),
    [filter, setFilter] = useState(''),
    [data, show] = useState<Data>(),
    [error, fail] = useState(''),
    [version, reload] = useState(0),
    [note, say] = useState(''),
    [task, edit] = useState<Task>(),
    [resume, focus] = useState(''),
    [sheetPayment, setSheetPayment] = useState<Payment>(),
    [sheetReturn, setSheetReturn] = useState<Returned>();
  const paymentPrint = usePrintJob();
  const returnPrint = usePrintJob();
  useEffect(() => {
    document.title = pageTitleForPath(location.pathname);
    let active = true;
    show(undefined);
    fail('');
    load(mode, branchId, permissions)
      .then((result) => {
        if (active) show(result);
      })
      .catch((e) => {
        if (active) fail(message(e));
      });
    return () => {
      active = false;
    };
  }, [mode, branchId, permissions, version, title]);
  useEffect(() => {
    if (!resume || !data?.stock) return;
    const receipt = data.stock.receipts.find((r) => r.id === resume);
    if (receipt) edit({ kind: 'receipt', receipt });
    focus('');
  }, [data, resume]);
  function change(t: Tab) {
    select(t);
    search('');
    setFilter('');
  }
  function saved(text: string, id?: string) {
    edit(undefined);
    show(undefined);
    say(text);
    if (receiving) {
      change(id ? 'draft' : 'posted');
      focus(id ?? '');
    }
    reload((v) => v + 1);
  }
  const matches = (...parts: (string | null)[]) =>
    parts.join(' ').toLowerCase().includes(query.trim().toLowerCase());
  const narrow = useNarrow();
  const stock = data?.stock,
    ready = data?.ready ?? null,
    all = data?.bills ?? [],
    bills = all.filter(
      (b) => matches(b.invoice_number, b.supplier_name) && (!filter || state(b) === filter),
    );
  const receipts =
    stock?.receipts.filter(
      (r) =>
        r.status === tab &&
        matches(r.number, r.reference, ...r.lines.map((l) => l.name + ' ' + l.batch)),
    ) ?? [];
  const create =
    receiving ||
    [
      'inventory.read',
      'purchasing.invoice.post',
      'purchasing.supplier.read',
      'purchasing.invoice.read',
    ].every(can);
  const drafts = stock?.receipts.filter((r) => r.status === 'draft') ?? [];
  const counts = {
    bills: all.length,
    payments: data?.payments?.length,
    returns: data?.returns?.length,
    draft: stock?.receipts.filter((r) => r.status === 'draft').length,
    posted: stock?.receipts.filter((r) => r.status === 'posted').length,
  };
  return (
    <div className="supply">
      <div className="su-head">
        <div>
          <h1>{title}</h1>
          <small>
            <Icon name="pin" /> {branchName}
          </small>
        </div>
        <div className="su-actions">
          <Button
            className="quiet refresh-control"
            icon="refresh"
            onClick={() => {
              say('');
              reload((v) => v + 1);
            }}
          >
            تحديث
          </Button>
          {create && (
            <Button
              disabled={!data}
              icon="plus"
              onClick={() => edit({ kind: receiving ? 'new' : 'invoice' })}
            >
              {receiving ? 'سند جديد' : 'فاتورة جديدة'}
            </Button>
          )}
        </div>
      </div>
      {note && <Notice kind="success">{note}</Notice>}
      {error ? (
        <Notice kind="error">{error}</Notice>
      ) : !data ? (
        <Notice kind="loading">جارٍ تحميل السجلات…</Notice>
      ) : (
        <>
          {data.bills && (
            <section className="su-metrics" aria-label="إجماليات كل فواتير الفرع">
              {(
                [
                  ['إجمالي الفواتير', 'total_minor', 'purchasing'],
                  ['المدفوع', 'paid_minor', 'bank'],
                  ['المرتجعات', 'returned_minor', 'receiving'],
                  ['المتبقي للموردين', 'outstanding_minor', 'clipboard'],
                ] as const
              ).map(([label, key, icon]) => (
                <div key={key}>
                  <span>
                    <Icon name={icon} />
                  </span>
                  <small>{label}</small>
                  <strong>
                    <bdi>{totals(all, key)}</bdi>
                  </strong>
                </div>
              ))}
            </section>
          )}
          {receiving && drafts.length > 0 && (
            <section className="su-pending" aria-label="مسودات الاستلام المعلقة">
              <div className="su-pending-head">
                <div>
                  <h2>
                    <Icon name="warning" />
                    مسودات معلقة ({drafts.length})
                  </h2>
                  <small>
                    لم تُرحّل بعد، ولا يتغيّر المخزون قبل الترحيل. راجع عمر كل مسودة ثم أكملها أو
                    رحّلها.
                  </small>
                </div>
                {tab !== 'draft' && (
                  <Button className="quiet" icon="clipboard" onClick={() => change('draft')}>
                    عرض في السجل
                  </Button>
                )}
              </div>
              <ul className="su-pending-list">
                {drafts.map((receipt) => {
                  const age = draftAge(receipt.receivedAt);
                  return (
                    <li key={receipt.id} className={age.stale ? 'is-stale' : undefined}>
                      <span className="su-pending-identity">
                        <b>
                          <bdi>{receipt.number}</bdi>
                        </b>
                        <small>
                          {sources[receipt.source]} · {receipt.reference || 'بلا مرجع'} ·{' '}
                          {receipt.lines.length} بنود
                        </small>
                      </span>
                      <span className="su-pending-age">
                        <Icon name="calendar" />
                        <small>عمر المسودة</small>
                        <strong>{age.label}</strong>
                      </span>
                      <Button className="quiet" onClick={() => edit({ kind: 'receipt', receipt })}>
                        متابعة السند
                      </Button>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
          {receiving && ready && (
            <section className="su-ready" aria-label="سندات مرحّلة جاهزة للفوترة">
              <div className="su-ready-head">
                <div>
                  <h2>سندات مرحّلة جاهزة للفوترة</h2>
                  <small>
                    سندات مورد رُحّلت ولم تصدر لها فاتورة · قراءة فقط من صفحة الاستلام.
                  </small>
                </div>
                <a href="/app/purchasing">إصدار الفاتورة من المشتريات</a>
              </div>
              {ready.receipts.length ? (
                <ul className="su-ready-list">
                  {ready.receipts.map((row) => (
                    <li key={row.id}>
                      <span>
                        <b>
                          <bdi>{row.receiptNumber}</bdi>
                        </b>
                        <small>
                          <bdi>{row.receivedAt.slice(0, 10)}</bdi> · {row.lineCount} بنود
                        </small>
                      </span>
                      <span className="su-ready-value">
                        <small>قيمة المقبول</small>
                        <b>
                          <bdi>{moneyText(ready.currency, row.totalMinor)}</bdi>
                        </b>
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="su-note">لا توجد سندات بانتظار الفوترة.</p>
              )}
            </section>
          )}
          <section className="panel">
            <div className="su-tabs">
              {tabs.map((t) => (
                <button key={t} aria-pressed={tab === t} onClick={() => change(t)}>
                  {labels[t]} <b>{counts[t]}</b>
                </button>
              ))}
            </div>
            <div className="su-tools">
              <SearchField
                label="بحث في السجل"
                placeholder={
                  receiving
                    ? 'رقم السند أو المرجع أو الصنف أو الدفعة'
                    : 'اسم المورد أو رقم المستند أو المرجع'
                }
                value={query}
                onChange={search}
              />
              {tab === 'bills' && (
                <SelectField
                  label="حالة الفاتورة"
                  options={['', 'مستحقة', 'متأخرة', 'مسدّدة'].map((value) => ({
                    value,
                    label: value || 'كل الحالات',
                  }))}
                  value={filter}
                  onChange={setFilter}
                />
              )}
            </div>
            <small className="su-caption">
              {receiving
                ? 'مسوداتي وآخر 30 سندًا رحّلتها من حسابي · لا يتغيّر المخزون قبل الترحيل'
                : data.bills
                  ? 'المؤشرات لجميع فواتير الفرع قبل التصفية · المبالغ بوحدة العملة الرئيسية'
                  : 'سجلات الفرع المتاحة لحسابك'}
            </small>
            <div key={tab + query + filter}>
              {stock ? (
                <Register<Receipt>
                  narrow={narrow}
                  name={labels[tab]}
                  rows={receipts}
                  columns={[
                    { label: 'رقم السند', cell: (r) => <bdi>{r.number}</bdi> },
                    { label: 'المصدر', cell: (r) => sources[r.source] },
                    { label: 'المرجع', cell: (r) => <bdi>{r.reference || '—'}</bdi> },
                    { label: 'الاستلام', cell: (r) => r.receivedAt.slice(0, 10) },
                    { label: 'البنود', cell: (r) => r.lines.length },
                    // Draft age only means something in the drafts register.
                    ...(tab === 'draft'
                      ? [
                          {
                            label: 'عمر المسودة',
                            cell: (receipt: Receipt) => {
                              const age = draftAge(receipt.receivedAt);
                              return (
                                <span className={'su-age-chip' + (age.stale ? ' is-stale' : '')}>
                                  {age.label}
                                </span>
                              );
                            },
                          },
                        ]
                      : []),
                    {
                      label: 'الإجراء',
                      cell: (receipt) => (
                        <Button className="quiet" onClick={() => edit({ kind: 'receipt', receipt })}>
                          {receipt.status === 'posted' ? 'التفاصيل' : 'متابعة السند'}
                        </Button>
                      ),
                    },
                  ]}
                />
              ) : tab === 'bills' ? (
                <Register<Bill>
                  narrow={narrow}
                  name={labels[tab]}
                  rows={bills}
                  columns={[
                    {
                      label: 'الفاتورة',
                      cell: (b) => (
                        <div>
                          <bdi>{b.invoice_number}</bdi>
                          <small>{b.invoice_date}</small>
                        </div>
                      ),
                    },
                    { label: 'المورد', cell: (b) => b.supplier_name },
                    { label: 'الإجمالي', cell: (b) => price(b, b.total_minor) },
                    { label: 'المتبقي', cell: (b) => price(b, b.outstanding_minor) },
                    {
                      // Both figures are already on the invoice list contract.
                      label: 'التسوية',
                      cell: (b) => (
                        <span className="su-settle">
                          <small>
                            مسدّد <bdi>{format(b, b.paid_minor)}</bdi>
                          </small>
                          <small>
                            مرتجع <bdi>{format(b, b.returned_minor)}</bdi>
                          </small>
                        </span>
                      ),
                    },
                    { label: 'الحالة', cell: (b) => status(state(b)) },
                    {
                      label: 'الإجراء',
                      cell: (bill) => (
                        <Button className="quiet" onClick={() => edit({ kind: 'bill', bill })}>
                          التفاصيل
                        </Button>
                      ),
                    },
                  ]}
                />
              ) : tab === 'payments' ? (
                <Register<Payment>
                  narrow={narrow}
                  name={labels[tab]}
                  rows={(data.payments ?? []).filter((p) =>
                    matches(p.supplier_name, p.external_reference),
                  )}
                  columns={[
                    { label: 'المورد', cell: (p) => p.supplier_name },
                    { label: 'وقت الدفع', cell: (p) => formatDateTime(p.paid_at) },
                    {
                      label: 'الطريقة',
                      cell: (p) => (p.payment_method === 'cash' ? 'نقدًا' : 'تحويل بنكي'),
                    },
                    { label: 'المبلغ', cell: (p) => price(p, p.amount_minor) },
                    { label: 'المرجع', cell: (p) => <bdi>{p.external_reference || '—'}</bdi> },
                    {
                      label: 'الحالة',
                      cell: (p) => status(p.status === 'posted' ? 'مرحّل' : 'قيد المعالجة'),
                    },
                    {
                      label: 'الإجراء',
                      cell: (p) => (
                        <Button
                          className="quiet"
                          icon="print"
                          onClick={() => {
                            flushSync(() => setSheetPayment(p));
                            paymentPrint.print(printFilename('سند-صرف', p.supplier_name, branchName));
                          }}
                        >
                          طباعة
                        </Button>
                      ),
                    },
                  ]}
                />
              ) : (
                <Register<Returned>
                  narrow={narrow}
                  name={labels[tab]}
                  rows={(data.returns ?? []).filter((r) =>
                    matches(r.supplier_name, r.invoice_number, r.return_number, r.reason),
                  )}
                  columns={[
                    {
                      label: 'المرتجع',
                      cell: (r) => (
                        <div>
                          <bdi>{r.return_number}</bdi>
                          <small>{r.return_date}</small>
                        </div>
                      ),
                    },
                    { label: 'المورد', cell: (r) => r.supplier_name },
                    { label: 'الفاتورة', cell: (r) => <bdi>{r.invoice_number}</bdi> },
                    { label: 'القيمة', cell: (r) => price(r, r.total_minor) },
                    { label: 'السبب', cell: (r) => r.reason },
                    {
                      label: 'الحالة',
                      cell: (r) => status(r.status === 'posted' ? 'مرحّل' : 'قيد المعالجة'),
                    },
                    {
                      label: 'الإجراء',
                      cell: (row) => (
                        <Button
                          className="quiet"
                          icon="print"
                          onClick={() => {
                            flushSync(() => setSheetReturn(row));
                            returnPrint.print(printFilename('مرتجع-مشتريات', row.return_number, branchName));
                          }}
                        >
                          طباعة
                        </Button>
                      ),
                    },
                  ]}
                />
              )}
              {tab === 'returns' && (
                <p className="su-note">
                  المرتجع يخرج المخزون فور الترحيل ويُسجَّل في سجل المورد؛ ولا يتضمن عقد قائمة
                  المرتجعات رقم حركة المخزون، فيُتابع أثرها من صفحة المخزون.
                </p>
              )}
            </div>
          </section>
        </>
      )}
      <footer className="su-actions">
        {!receiving && can('inventory.receipt.post') && can('catalog.product.read') && (
          <a href="/app/receiving">استلام البضائع</a>
        )}
        {receiving && ['invoice', 'payment', 'return'].some((t) => can(`purchasing.${t}.read`)) && (
          <a href="/app/purchasing">المشتريات</a>
        )}
        {can('purchasing.supplier.read') && <a href="/app/suppliers">دليل الموردين</a>}
      </footer>
      {sheetPayment ? (
        <SupplierPayment
          ref={paymentPrint.ref}
          identity={{ branchName }}
          status={sheetPayment.status === 'posted' ? 'مرحّل' : 'قيد المعالجة'}
          date={formatDateTime(sheetPayment.paid_at)}
          supplier={sheetPayment.supplier_name}
          method={sheetPayment.payment_method === 'cash' ? 'نقدًا' : 'تحويل بنكي'}
          reference={sheetPayment.external_reference}
          amount={sheetPayment.amount_minor}
          scale={sheetPayment.currency_minor_scale}
          currency={sheetPayment.currency_code}
        />
      ) : null}
      {sheetReturn ? (
        <PurchaseReturn
          ref={returnPrint.ref}
          identity={{ branchName }}
          number={sheetReturn.return_number}
          status={sheetReturn.status === 'posted' ? 'مرحّل' : 'قيد المعالجة'}
          date={sheetReturn.return_date}
          supplier={sheetReturn.supplier_name}
          invoiceNumber={sheetReturn.invoice_number}
          reason={sheetReturn.reason}
          total={sheetReturn.total_minor}
          scale={sheetReturn.currency_minor_scale}
          currency={sheetReturn.currency_code}
        />
      ) : null}
      {task && (
        <Editor
          task={task}
          branch={branchId}
          name={branchName}
          stock={stock}
          can={can}
          saved={saved}
          close={() => edit(undefined)}
        />
      )}
    </div>
  );
}
