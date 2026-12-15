import { useEffect, useState } from 'react';
import { Button, Icon, Notice, SelectField, SearchField } from '../ui/controls';
import { DataTable, Panel } from '../ui/data';
import {
  accounting,
  chart,
  csv,
  dated,
  labels,
  problem,
  tabs,
  type Account,
  type Context,
  type Period,
  type Range,
  type Sheet,
  type Row,
  type Tab,
} from './model';
import { operational } from './reports';
import { Journal, ChangePeriod } from './Dialogs';
import './books.css';
function day(ago = 0) {
  return new Date(Date.now() - ago * 86400000).toISOString().slice(0, 10);
}
function download(data: Sheet, caption: string, tab: Tab) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv(data, caption)], { type: 'text/csv;charset=utf-8' }));
  a.download = tab + '-' + day() + '.csv';
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
export default function Books(ctx: Context) {
  const list = tabs(ctx),
    [tab, select] = useState(list[0]),
    [range, setRange] = useState({ from: day(29), to: day() }),
    [account, choose] = useState('');
  const reports = ctx.mode === 'reports';
  if (!tab) return <Notice kind="error">لا توجد صلاحية للعرض.</Notice>;
  return (
    <div className="books">
      <div className="books-head">
        <div>
          <h1>{reports ? 'التقارير والتحليلات' : 'المحاسبة'}</h1>
          <small>
            <Icon name="pin" />
            {ctx.name}
          </small>
        </div>
        {reports && ctx.permissions.includes('accounting.reconcile') ? (
          <a href="/app/accounting">
            <Icon name="bank" />
            المحاسبة
          </a>
        ) : !reports && ctx.permissions.includes('reports.read') ? (
          <a href="/app/reports">
            <Icon name="reports" />
            التقارير
          </a>
        ) : null}
      </div>
      <div className={reports ? 'books-tabs books-reports' : 'books-tabs'}>
        {list.map((t) => (
          <button key={t} aria-pressed={tab === t} onClick={() => select(t)}>
            {labels[t]}
          </button>
        ))}
      </div>
      <View
        key={tab}
        ctx={ctx}
        tab={tab}
        range={range}
        apply={setRange}
        selected={account}
        ledger={(id) => {
          choose(id);
          select('ledger');
        }}
      />
    </div>
  );
}
function View({
  ctx,
  tab,
  range,
  apply,
  selected,
  ledger,
}: {
  ctx: Context;
  tab: Tab;
  range: Range;
  apply: (r: Range) => void;
  selected: string;
  ledger: (id: string) => void;
}) {
  const { branch, mode, name, permissions } = ctx;
  const [draft, edit] = useState(range),
    [page, go] = useState(1),
    [revision, bump] = useState(0),
    [accounts, setAccounts] = useState<Account[]>([]),
    [id, setId] = useState(selected),
    [search, filter] = useState('');
  const [journal, open] = useState(''),
    [period, change] = useState<Period | null>(),
    [success, notify] = useState('');
  const [result, set] = useState<{ key: string; data?: Sheet; error?: string }>();
  const key = JSON.stringify([branch, tab, range, page, revision, id]);
  const isLedger = tab === 'ledger',
    withDates = dated(tab);
  useEffect(() => {
    let live = true;
    async function read() {
      if (isLedger) {
        const list = await chart(branch);
        if (!live) return;
        if (!list.length) throw Error();
        setAccounts(list);
        if (!list.some((a) => a.id === id)) {
          const first = list[0];
          if (first) setId(first.id);
          return;
        }
      }
      const data =
        mode === 'reports'
          ? await operational(branch, tab, range)
          : await accounting(branch, tab, range, page, id);
      if (live) set({ key, data });
    }
    read().catch((e) => {
      if (live) set({ key, error: problem(e) });
    });
    return () => {
      live = false;
    };
  }, [key]);
  const account = accounts.find((a) => a.id === id);
  const data = result?.key === key ? result.data : undefined,
    error = result?.key === key ? result.error : undefined;
  const dirty = withDates && (draft.from !== range.from || draft.to !== range.to);
  const term = search.trim().toLowerCase();
  const visible =
    data && term
      ? {
          ...data,
          blocks: data.blocks.map((b) => ({
            ...b,
            rows: b.rows.filter((r) => r.cells.join(' ').toLowerCase().includes(term)),
          })),
        }
      : data;
  const caption = [
    name,
    labels[tab],
    account && account.account_code + ' ' + account.account_name,
    withDates ? 'من ' + range.from + ' إلى ' + range.to : 'بتاريخ ' + day(),
    visible?.currency,
    visible?.more !== undefined ? 'صفحة ' + page : '',
    term ? 'بحث: ' + term : '',
  ]
    .filter(Boolean)
    .join(' · ');
  const canLedger = tabs(ctx).includes('ledger');
  return (
    <>
      <form
        className="panel books-tools"
        onSubmit={(e) => {
          e.preventDefault();
          apply({ ...draft });
          go(1);
          bump((n) => n + 1);
          notify('');
        }}
      >
        {isLedger && accounts.length > 0 && (
          <SelectField
            label="الحساب"
            value={id}
            onChange={(v) => {
              setId(v);
              go(1);
            }}
            options={accounts.map((a) => ({
              value: a.id,
              label: a.account_code + ' · ' + a.account_name,
            }))}
          />
        )}
        {withDates && (
          <>
            <label>
              من
              <input
                type="date"
                max={mode === 'reports' ? day() : undefined}
                required
                value={draft.from}
                onChange={(e) => edit({ ...draft, from: e.target.value })}
              />
            </label>
            <label>
              إلى
              <input
                type="date"
                min={draft.from}
                max={mode === 'reports' ? day() : undefined}
                required
                value={draft.to}
                onChange={(e) => edit({ ...draft, to: e.target.value })}
              />
            </label>
          </>
        )}
        {tab === 'accounts' && <SearchField label="بحث في الحسابات" value={search} onChange={filter} />}
        <Button icon="refresh" type="submit">
          {dirty ? 'تطبيق' : 'تحديث'}
        </Button>
        {tab === 'periods' && permissions.includes('accounting.period.manage') && (
          <Button icon="plus" onClick={() => change(null)}>
            إنشاء فترة
          </Button>
        )}
        <div className="books-buttons">
          <Button
            className="quiet"
            icon="download"
            disabled={!visible || dirty}
            onClick={() => visible && download(visible, caption, tab)}
          >
            CSV
          </Button>
          <Button
            className="quiet"
            icon="print"
            disabled={!visible || dirty}
            onClick={() => window.print()}
          >
            طباعة
          </Button>
        </div>
      </form>
      {success && <Notice kind="success">{success}</Notice>}
      {error ? (
        <Notice kind="error">{error}</Notice>
      ) : !visible ? (
        <Notice kind="loading">تحميل البيانات…</Notice>
      ) : (
        <div className="books-sheet">
          <div className="books-caption">{caption}</div>
          {!!visible.stats.length && (
            <div className="books-stats">
              {visible.stats.map(([label, value], i) => (
                <div className="panel" key={label}>
                  <span>{label}</span>
                  <strong>
                    <bdi>{value}</bdi>
                  </strong>
                  <Icon name={['reports', 'clipboard', 'bank', 'orders'][i] ?? 'reports'} />
                </div>
              ))}
            </div>
          )}
          {visible.note && (
            <div className="books-note">
              <Icon name="info" />
              {visible.note}
            </div>
          )}
          {visible.blocks.map((block) => (
            <Panel title={block.title} key={block.title} icon={mode === 'reports' ? 'reports' : 'bank'}>
              <DataTable
                label={block.title}
                empty="لا توجد نتائج للعرض."
                rows={block.rows}
                rowKey={(r) => r.cells.join('|') + block.rows.indexOf(r)}
                columns={block.headers.map((label, i) => ({
                  label,
                  cell: (r: Row) => {
                    const p = r.period,
                      action = p?.status === 'open' ? 'close' : 'reopen';
                    return (
                      <div className="books-cell">
                        <bdi>{r.cells[i]}</bdi>
                        {i === 1 && r.share !== undefined && (
                          <progress aria-label="نسبة الطلبات" max={1} value={r.share} />
                        )}
                        {i === 0 && r.journal && (
                          <button className="ui-trigger" onClick={() => open(r.journal!)}>
                            التفاصيل
                          </button>
                        )}
                        {i === 0 && r.account && canLedger && (
                          <button className="ui-trigger" onClick={() => ledger(r.account!)}>
                            كشف الحساب
                          </button>
                        )}
                        {i === 0 && p && permissions.includes('accounting.period.' + action) && (
                          <Button className="quiet" onClick={() => change(p)}>
                            {action === 'close' ? 'إقفال' : 'إعادة فتح'}
                          </Button>
                        )}
                      </div>
                    );
                  },
                }))}
              />
            </Panel>
          ))}
          {(page > 1 || visible.more) && (
            <div className="ui-pages">
              <Button disabled={page === 1 || dirty} onClick={() => go(page - 1)}>
                السابق
              </Button>
              صفحة {page}
              <Button disabled={!visible.more || dirty} onClick={() => go(page + 1)}>
                التالي
              </Button>
            </div>
          )}
        </div>
      )}
      {journal && <Journal id={journal} branch={branch} close={() => open('')} />}
      {period !== undefined && (
        <ChangePeriod
          period={period}
          branch={branch}
          name={name}
          close={() => change(undefined)}
          done={() => {
            change(undefined);
            notify('تم تحديث الفترات المحاسبية.');
            bump((n) => n + 1);
          }}
        />
      )}
    </>
  );
}
