import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button, Icon, Notice, SearchField, SelectField } from '../ui/controls';
import { DataTable, Pagination } from '../ui/data';
import { statuses, statusLabel } from '../orders';
import {
  actions,
  courierCards,
  date,
  message,
  methodName,
  operationalSummary,
  readQueue,
  resultCount,
  staffCards,
  tasks,
  waitingInfo,
  type Filter,
  type Queue,
  type Row,
} from './model';
import { OrderDialog, Contact, queueWaybillProps, type Selection } from './OrderDialog';
import { CourierWaybill, printFilename, usePrintJob } from '../print';
import './dispatch.css';
import { useSearchIntent } from '../search/intent';
import { formatNumber } from '../lib/formatters';
import { pageTitleForPath } from '../lib/page-titles';
type Props = { viewerId: string; mode: 'orders' | 'courier'; branchName: string; branchId: string; permissions?: string[] };
export function Dispatch({ viewerId, mode, branchName, branchId, permissions = [] }: Props) {
  const courier = mode === 'courier',
    title = courier ? 'مهام التوصيل' : 'الطلبات والعمليات',
    labels = courier ? tasks : statuses;
  const [searchIntent, , searchIntentRevision] = useSearchIntent('/app/' + mode, viewerId, branchId);
  const [filters, set] = useState<Filter>(() => {
    const status = new URLSearchParams(location.search).get('status') ?? '';
    // `submitted` is an internal birth status that advances to under_review on
    // read (migration 0036): never keep it as a live filter or card.
    const live = status !== 'submitted' && Object.hasOwn(labels, status) ? status : '';
    return { method: '', status: live, search: searchIntent, page: 1 };
  });
  const [data, show] = useState<Queue>(),
    [version, reload] = useState(0),
    [error, fail] = useState(''),
    [notice, say] = useState(''),
    [selection, select] = useState<Selection>();
  const [pending, wait] = useState(true);
  const waybillPrint = usePrintJob();
  const [waybillRow, setWaybillRow] = useState<Row>();
  const [waybillTick, setWaybillTick] = useState(0);
  const pendingWaybill = useRef(false);
  const canViewBranchQueue = courier && permissions.includes('orders.read');
  const [scope, setScope] = useState<'mine' | 'branch'>('mine');
  useEffect(() => { if (searchIntent) set((current) => ({ ...current, search: searchIntent, page: 1 })); }, [searchIntent, searchIntentRevision]);
  useEffect(() => {
    document.title = pageTitleForPath(location.pathname);
    let current = true;
    wait(true);
    fail('');
    const timer = setTimeout(
      () =>
        readQueue(branchId, courier && scope === 'mine', filters)
          .then((result) => {
            if (!current) return;
            const pages = Math.max(1, Math.ceil(result.total / result.pageSize));
            if (filters.page > pages) {
              set({ ...filters, page: pages });
              return;
            }
            show(result);
            wait(false);
          })
          .catch((e) => {
            if (current) {
              show(undefined);
              fail(message(e));
              wait(false);
            }
          }),
      filters.search ? 240 : 0,
    );
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [branchId, courier, scope, filters, version, title]);
  function change(patch: Partial<Filter>) {
    say('');
    set({ ...filters, page: 1, ...patch });
    if (patch.status !== undefined)
      history.replaceState(
        null,
        '',
        location.pathname + (patch.status ? '?status=' + encodeURIComponent(patch.status) : ''),
      );
  }
  function refresh(text = '') {
    say(text);
    reload((n) => n + 1);
  }
  const cards = courier && scope === 'mine' ? courierCards : staffCards;
  const all = Object.values(data?.counts ?? {}).reduce((a, b) => a + b, 0);
  const filtered = !!(filters.search.trim() || filters.status || filters.method);
  const empty = filtered
    ? courier && scope === 'mine' ? 'لا توجد مهام تطابق البحث أو التصفية الحالية.' : 'لا توجد طلبات تطابق البحث أو التصفية الحالية.'
    : courier && scope === 'mine' ? 'لا توجد مهام توصيل مسندة إليك حاليًا.' : 'لا توجد طلبات في هذا الفرع حاليًا.';
  const details = (row: Row) => select({ row, action: undefined });
  function printWaybill(row: Row) {
    pendingWaybill.current = true;
    setWaybillRow(row);
    setWaybillTick((n) => n + 1);
  }
  const printWaybillSheet = waybillPrint.print;
  useLayoutEffect(() => {
    if (!pendingWaybill.current || !waybillRow) return;
    pendingWaybill.current = false;
    printWaybillSheet(printFilename('بوليصة', waybillRow.orderNumber, branchName));
  }, [waybillTick, waybillRow, branchName, printWaybillSheet]);
  return (
    <div className={'dispatch-page ui-page-grid ' + mode}>
      <div className="dispatch-head">
        <div className="dispatch-head-identity">
          <h1>{title}</h1>
          <div className="dispatch-head-context">
            <small className="ui-page-meta dispatch-branch-line">
              <Icon name="pin" />
              <span className="dispatch-branch-badge">{branchName}</span>
              {courier && scope === 'mine' ? ' · المهام المسندة إليك' : ''}
            </small>
            {data && !(courier && scope === 'mine') && (
              <small className="dispatch-ops-summary">
                <Icon name="clipboard" />
                <span>{operationalSummary(data.counts)}</span>
              </small>
            )}
          </div>
        </div>
        <Button className="quiet dispatch-refresh" icon="refresh" onClick={() => refresh()}>
          تحديث
        </Button>
      </div>
      {notice && <Notice kind="success">{notice}</Notice>}
      {canViewBranchQueue && (
        <div className="dispatch-scope" role="group" aria-label="نطاق المهام">
          <button type="button" aria-pressed={scope === 'mine'} onClick={() => { setScope('mine'); history.replaceState(null, '', location.pathname); set({ ...filters, status: '', method: '', search: '', page: 1 }); }}>مهامي</button>
          <button type="button" aria-pressed={scope === 'branch'} onClick={() => { setScope('branch'); history.replaceState(null, '', location.pathname); set({ ...filters, status: '', method: '', search: '', page: 1 }); }}>الكل في الفرع</button>
        </div>
      )}
      {data && (
        <div className="dispatch-metrics" role="group" aria-label="بطاقات حالة الطلبات">
          {cards.map(({ key, label, icon, tone }) => (
            <button
              key={key}
              className={'dispatch-metric tone-' + tone}
              aria-pressed={filters.status === key}
              onClick={() => change({ status: key, method: '', search: '' })}
            >
              <span className="dispatch-metric-icon">
                <Icon name={icon} />
              </span>
              <div className="dispatch-metric-text">
                <span className="dispatch-metric-label">{label}</span>
                <strong>{formatNumber(key ? (data.counts[key] ?? 0) : all)}</strong>
              </div>
            </button>
          ))}
        </div>
      )}
      <section className="panel">
        <div className="dispatch-tools">
          <SearchField
            label="بحث في الطلبات"
            placeholder="رقم الطلب أو اسم العميل أو الهاتف"
            value={filters.search}
            onChange={(search) => change({ search })}
          />
          <SelectField
            label="الحالة"
            value={filters.status}
            options={[
              { value: '', label: 'كل الحالات' },
              ...Object.entries(courier && scope === 'mine' ? tasks : statuses)
                .filter(([value]) => value !== 'submitted')
                .map(([value, label]) => ({ value, label })),
            ]}
            onChange={(status) => change({ status })}
          />
          {!courier && (
            <SelectField
              label="طريقة الاستلام"
              value={filters.method}
              options={[
                { value: '', label: 'كل طرق الاستلام' },
                { value: 'delivery', label: 'توصيل' },
                { value: 'pickup', label: 'استلام من الفرع' },
              ]}
              onChange={(method) => change({ method })}
            />
          )}
          {filtered && (
            <Button
              className="quiet dispatch-clear-filters"
              icon="close"
              onClick={() => change({ search: '', status: '', method: '' })}
            >
              إعادة ضبط التصفية
            </Button>
          )}
        </div>
        {error ? (
          <Notice kind="error">{error}</Notice>
        ) : pending || !data ? (
          <div className="dispatch-skeleton ui-skeleton" role="status" aria-label="جارٍ تحميل قائمة الطلبات">
            <span /><span /><span />
          </div>
        ) : (
          <>
            <small className="dispatch-note">
              {resultCount(data.total)} · {courier && scope === 'mine' ? 'الطلبات في الطريق أولًا' : 'الأحدث إرسالًا أولًا'} · المؤشرات
              قبل التصفية
            </small>
            {courier ? (
              data.rows.length ? (
                <div className="delivery-grid">
                  {data.rows.map((row) => (
                    <article key={row.id}>
                      <div className="dispatch-head">
                        <h2>
                          <Icon name="orders" />
                          <bdi className="dispatch-ltr-id" dir="ltr">{row.orderNumber}</bdi>
                        </h2>
                        <span className={'status ' + row.status}>{tasks[row.status]}</span>
                      </div>
                      <small>إسناد: {date(row.sortAt)}</small>
                      <Contact
                        name={row.contactName}
                        phone={row.contactPhone}
                        address={row.address}
                        notes={row.notes}
                      />
                      <div className="dispatch-actions">
                        <Button className="quiet" icon="print" onClick={() => printWaybill(row)}>
                          طباعة بوليصة التسليم
                        </Button>
                        {row.status === 'dispatched' ? (
                          <Button onClick={() => select({ row, action: 'deliver' })}>
                            {actions.deliver}
                          </Button>
                        ) : null}
                      </div>
                      {row.status === 'dispatched' ? (
                        <div
                          className="dispatch-danger-zone dispatch-courier-danger"
                          role="group"
                          aria-label="منطقة الإجراءات الحساسة"
                        >
                          <span className="dispatch-danger-zone-label">منطقة إجراءات حساسة</span>
                          <Button className="negative" onClick={() => select({ row, action: 'fail' })}>
                            {actions.fail}
                          </Button>
                        </div>
                      ) : (
                        <small>تتاح إجراءات التسليم بعد إطلاق الطلب من الفرع.</small>
                      )}
                    </article>
                  ))}
                </div>
              ) : (
                <Notice kind="empty">{empty}</Notice>
              )
            ) : (
              <DataTable
                label="طلبات الفرع"
                rows={data.rows}
                rowKey={(row) => row.id}
                empty={empty}
                columns={[
                  {
                    label: 'رقم الطلب',
                    cell: (r) => (
                      <button className="dispatch-number" dir="ltr" onClick={() => details(r)}>
                        <bdi className="dispatch-ltr-id" dir="ltr">{r.orderNumber}</bdi>
                      </button>
                    ),
                  },
                  {
                    label: 'العميل',
                    cell: (r) => (
                      <div>
                        {r.contactName}
                        {r.contactPhone && (
                          <small className="dispatch-phone-cell">
                            <bdi className="dispatch-ltr-id" dir="ltr">{r.contactPhone}</bdi>
                          </small>
                        )}
                      </div>
                    ),
                  },
                  {
                    label: 'الاستلام',
                    cell: (r) => (
                      <div className="dispatch-method">
                        <Icon name={r.deliveryMethod === 'delivery' ? 'courier' : 'building'} />
                        {methodName(r.deliveryMethod)}
                      </div>
                    ),
                  },
                  {
                    label: 'الحالة والمسؤول',
                    cell: (r) => {
                      const waiting = waitingInfo(r.waitingSince);
                      const rejectedReturn = r.partnerReturnBadge?.includes('رفض') === true;
                      return (
                        <div className="dispatch-status-stack">
                          <div className="dispatch-status-primary">
                            <span className={'status status-badge ' + r.status}>{statusLabel(r.status)}</span>
                            {waiting && (
                              <span
                                className={'dispatch-waiting-badge' + (waiting.overdue ? ' is-overdue' : '')}
                                data-overdue={waiting.overdue ? 'true' : undefined}
                              >
                                <Icon name={waiting.overdue ? 'warning' : 'calendar'} />
                                <span>{waiting.text}</span>
                              </span>
                            )}
                          </div>
                          <div className="dispatch-status-flags">
                            {r.rxPending && (r.status === 'submitted' || r.status === 'under_review') && (
                              <small className="dispatch-flag">
                                <Icon name="prescription" />
                                <span>وصفة بانتظار الاعتماد</span>
                              </small>
                            )}
                            {r.routedToPartner &&
                              ['submitted', 'under_review', 'needs_revalidation'].includes(r.status) && (
                                <small className="dispatch-flag dispatch-flag-partner">
                                  <Icon name="branches" />
                                  <span>موجَّه لشريك</span>
                                </small>
                              )}
                            {r.partnerReturnBadge && (
                              <small
                                className={
                                  'dispatch-flag partner-return-badge ' +
                                  (rejectedReturn ? 'is-rejected' : 'is-no-reply')
                                }
                              >
                                <Icon name={rejectedReturn ? 'warning' : 'clock'} />
                                <span>{r.partnerReturnBadge}</span>
                              </small>
                            )}
                            {r.partnerWholesale && (
                              <small className="dispatch-flag dispatch-flag-wholesale" data-testid="partner-wholesale-badge">
                                <Icon name="store" />
                                <span>جملة شريك</span>
                              </small>
                            )}
                          </div>
                          {r.responsibility?.queueSummary && (
                            <small
                              className="dispatch-responsible-line"
                              title={r.responsibility.noteSummary}
                            >
                              {r.responsibility.queueSummary}
                            </small>
                          )}
                        </div>
                      );
                    },
                  },
                  {
                    label: 'وقت الطلب',
                    cell: (r) => (
                      <time dateTime={r.sortAt} className="dispatch-order-time">
                        {date(r.sortAt)}
                      </time>
                    ),
                  },
                  {
                    label: 'الإجراء',
                    cell: (r) => {
                      const canDecide =
                        r.canDecide !== undefined
                          ? r.canDecide
                          : r.approvalRequired === false
                            ? data.review
                            : Boolean(data.approve ?? data.review);
                      return (
                        <div className="dispatch-row-actions">
                          {canDecide && r.status === 'under_review' && (
                            <>
                              <Button className="quiet" onClick={() => select({ row: r, action: 'accept' })}>
                                قبول
                              </Button>
                              <Button className="negative" onClick={() => select({ row: r, action: 'reject' })}>
                                رفض
                              </Button>
                            </>
                          )}
                          <Button className="quiet" onClick={() => details(r)}>
                            التفاصيل
                          </Button>
                        </div>
                      );
                    },
                  },
                ]}
              />
            )}
            <Pagination
              page={filters.page}
              pages={Math.ceil(data.total / data.pageSize)}
              onChange={(page) => change({ page })}
            />
          </>
        )}
      </section>
      {waybillRow ? (
        <CourierWaybill ref={waybillPrint.ref} {...queueWaybillProps(waybillRow, branchName)} />
      ) : null}
      {selection && (
        <OrderDialog
          selection={selection}
          branchId={branchId}
          branchName={branchName}
          rights={{
            review: !!data?.review,
            approve: data?.approve,
            dispatch: !!data?.dispatch,
            sales: permissions.includes('sales.sale.post'),
            routePartner: permissions.includes('partner_requests.route'),
            partnerRoutingEnabled: data?.partnerRoutingEnabled === true,
          }}
          canOpenPos={permissions.includes('sales.sale.read')}
          close={() => select(undefined)}
          refresh={refresh}
        />
      )}
    </div>
  );
}
