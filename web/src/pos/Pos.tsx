import { useEffect, useState } from 'react';
import { Button, Icon, Notice, SearchField, SelectField } from '../ui/controls';
import { DataTable } from '../ui/data';
import { Counter } from './Counter';
import { Document } from './Document';
import { Shifts } from './Shifts';
import { pageTitleForPath } from '../lib/page-titles';
import { history, date, labels, message, money, type Context } from './model';
import './pos.css';
const tabs = {
  sell: ['بيع جديد', 'cart'],
  sales: ['سجل المبيعات', 'clipboard'],
  shift: ['وردياتي', 'bank'],
} as const;
export function Pos(ctx: Context) {
  const can = (p: string) => ctx.permissions.includes(p),
    sell = can('sales.sale.create') && can('catalog.product.read');
  const linkedSale = new URLSearchParams(location.search).get('sale') ?? '';
  const [tab, select] = useState<keyof typeof tabs>(
      linkedSale ? 'sales' : sell ? 'sell' : 'sales',
    ),
    [id, open] = useState(linkedSale);
  useEffect(() => {
    document.title = pageTitleForPath(location.pathname);
  }, []);
  return (
    <div className="till">
      <div className="till-head">
        <div>
          <h1>نقطة البيع</h1>
          <small>
            <Icon name="pin" /> {ctx.name}
          </small>
        </div>
        <div className="till-tabs">
          {(Object.keys(tabs) as (keyof typeof tabs)[])
            .filter((k) => (k === 'sell' ? sell : k === 'shift' ? can('cash.shift.read') : true))
            .map((k) => (
              <button key={k} aria-pressed={tab === k} onClick={() => select(k)}>
                <Icon name={tabs[k][1]} />
                {tabs[k][0]}
              </button>
            ))}
        </div>
      </div>
      {sell && (
        <div hidden={tab !== 'sell'}>
          <Counter ctx={ctx} open={open} viewing={id} />
        </div>
      )}
      {tab === 'sales' && <Journal branch={ctx.branch} open={open} refresh={id} />}
      {tab === 'shift' && <Shifts ctx={ctx} />}
      {id && <Document ctx={ctx} id={id} close={() => open('')} />}
    </div>
  );
}
function Journal({
  branch,
  open,
  refresh,
}: {
  branch: string;
  open: (id: string) => void;
  refresh: string;
}) {
  const [search, set] = useState(''),
    [status, filter] = useState(''),
    [page, go] = useState(0),
    [data, show] = useState<Awaited<ReturnType<typeof history>>>(),
    [error, fail] = useState(''),
    [version, reload] = useState(0);
  useEffect(() => {
    if (refresh) return;
    let live = true;
    fail('');
    show(undefined);
    const timer = setTimeout(
      () =>
        history(branch, search, status, page)
          .then((d) => {
            if (live) {
              if (!d.sales.length && page) go(page - 1);
              else show(d);
            }
          })
          .catch((e) => {
            if (live) fail(message(e));
          }),
      search ? 220 : 0,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [search, status, page, branch, refresh, version]);
  return (
    <section className="panel">
      <div className="till-tools">
        <SearchField
          label="رقم البيع أو الفاتورة"
          value={search}
          onChange={(v) => {
            set(v);
            go(0);
          }}
        />
        <SelectField
          label="حالة البيع"
          value={status}
          onChange={(v) => {
            filter(v);
            go(0);
          }}
          options={[
            { value: '', label: 'كل الحالات' },
            ...Object.entries(labels).map(([value, label]) => ({ value, label })),
          ]}
        />
        <Button className="quiet refresh-control" icon="refresh" onClick={() => reload((v) => v + 1)}>
          تحديث
        </Button>
      </div>
      {error ? (
        <Notice kind="error">{error}</Notice>
      ) : !data ? (
        <Notice kind="loading">تحميل السجل…</Notice>
      ) : (
        <>
          <DataTable
            label="سجل المبيعات"
            rows={data.sales}
            empty="لا توجد مبيعات مطابقة."
            rowKey={(r) => r.id}
            columns={[
              {
                label: 'رقم البيع',
                cell: (r) => (
                  <>
                    <bdi>{r.saleNumber}</bdi> {r.sourceType === 'order' && <small>من طلب</small>}
                  </>
                ),
              },
              { label: 'الفاتورة', cell: (r) => <bdi>{r.invoiceNumber || '—'}</bdi> },
              { label: 'التاريخ', cell: (r) => date(r.createdAt) },
              {
                label: 'الإجمالي',
                cell: (r) => <bdi>{money(r.totalMinor, r.scale, r.currencyCode)}</bdi>,
              },
              {
                label: 'الحالة',
                cell: (r) => (
                  <span
                    className={
                      'status ' +
                      (r.status === 'posted' ? 'delivered' : r.status === 'draft' ? 'under_review' : '')
                    }
                  >
                    {labels[r.status]}
                  </span>
                ),
              },
              {
                label: 'الإجراء',
                cell: (r) => (
                  <Button className="quiet" onClick={() => open(r.id)}>
                    التفاصيل
                  </Button>
                ),
              },
            ]}
          />
          {(page > 0 || data.hasMore) && (
            <div className="ui-pages">
              <Button disabled={!page} onClick={() => go(page - 1)}>
                السابق
              </Button>
              صفحة {page + 1}
              <Button disabled={!data.hasMore} onClick={() => go(page + 1)}>
                التالي
              </Button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
