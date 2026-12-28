import { useEffect, useMemo, useState } from 'react';
import { Button, Icon, Notice, SelectField, SearchField } from '../ui/controls';
import { DataTable, Panel } from '../ui/data';
import {
  accounting,
  chart,
  csv,
  currencyLabel,
  dated,
  formatter,
  labels,
  problem,
  tabs,
  type Account,
  type Context,
  type JournalStatus,
  type Period,
  type Range,
  type Sheet,
  type Row,
  type Tab,
} from './model';
import { operational } from './reports';
import { AssetStructureChart, CashFlowChart, FinancialKpis, SupplierObligationsChart } from './FinancialCharts';
import { AccountEditor, ChangePeriod, Journal, JournalEditor, ReverseJournal, StatusBadge } from './Dialogs';
import { rangeError } from './journal-draft';
import { PrintShell, PrintHeader, PrintFooter, PrintMetaGrid, PrintTable, PrintSummary, usePrintJob, DEFAULT_PHARMACY_NAME } from '../print';
import { exportToCsv, type CsvExportOptions } from '../export';
import './books.css';
function day(ago = 0) {
  return new Date(Date.now() - ago * 86400000).toISOString().slice(0, 10);
}
function download(data: Sheet, caption: string, tab: Tab, branchName: string) {
  const metadata = data.stats.map(([label, value]) => ({ label, value }));
  const options: CsvExportOptions = {
    title: caption,
    metadata,
    columns: data.blocks[0]?.headers ?? [],
    rows: data.blocks.flatMap((block) => block.rows.map((r) => r.cells)),
  };
  exportToCsv(options, labels[tab] ?? tab, branchName);
}

export function ReportBars({ rows }: { rows: Row[] }) {
  const values = rows.filter((row) => row.share !== undefined);
  if (!values.length) return null;
  return (
    <div className="books-report-chart" role="img" aria-label="توزيع الطلبات حسب الحالة">
      <h3>توزيع الطلبات حسب الحالة</h3>
      {values.map((row, index) => {
        const share = Math.max(0, Math.min(1, row.share ?? 0));
        return (
          <div className="books-report-bar-row" key={String(row.cells[0] ?? index)}>
            <span>{row.cells[0]}</span>
            <div className="books-report-bar-track" aria-hidden="true">
              <span style={{ inlineSize: `${share * 100}%` }} />
            </div>
            <bdi>{row.cells[1]}</bdi>
          </div>
        );
      })}
    </div>
  );
}
type Dialog =
  | { kind: 'details'; id: string }
  | { kind: 'editor'; id?: string }
  | { kind: 'reverse'; journal: { id: string; journal_number: string } }
  | { kind: 'account'; account?: Account }
  | { kind: 'period'; period: Period | null };

export default function Books(ctx: Context) {
  const list = tabs(ctx),
    [tab, select] = useState(list[0]),
    [range, setRange] = useState({ from: day(29), to: day() }),
    [account, choose] = useState(''),
    [drill, setDrill] = useState(false);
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
          <button
            key={t}
            aria-pressed={tab === t}
            onClick={() => {
              setDrill(false);
              select(t);
            }}
          >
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
        drill={drill}
        backTrial={() => {
          setDrill(false);
          select('trial-balance');
        }}
        ledger={(id) => {
          choose(id);
          setDrill(true);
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
  drill = false,
  backTrial,
}: {
  ctx: Context;
  tab: Tab;
  range: Range;
  apply: (r: Range) => void;
  selected: string;
  ledger: (id: string) => void;
  drill?: boolean;
  backTrial?: () => void;
}) {
  const { branch, mode, name, permissions } = ctx;
  const [draft, edit] = useState(range),
    [page, go] = useState(1),
    [revision, bump] = useState(0),
    [accounts, setAccounts] = useState<Account[]>([]),
    [id, setId] = useState(selected),
    [search, filter] = useState(''),
    [accountSearch, filterAccounts] = useState(''),
    [journalState, setJournalState] = useState<JournalStatus>('posted'),
    [formError, setFormError] = useState('');
  const [dialog, open] = useState<Dialog>(),
    [success, notify] = useState(''),
    narrow = useNarrowScreen();
  const [result, set] = useState<{ key: string; data?: Sheet; error?: string }>();
  const printJob = usePrintJob();
  const [printing, setPrinting] = useState(false);
  const key = JSON.stringify([branch, tab, range, page, revision, id, journalState]);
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
          : await accounting(branch, tab, range, page, id, journalState);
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
    visible?.currency ? currencyLabel(visible.currency) : '',
    tab === 'journals' ? (journalState === 'draft' ? 'مسودات' : 'مرحلة') : '',
    visible?.more !== undefined ? 'صفحة ' + page : '',
    term ? 'بحث: ' + term : '',
  ]
    .filter(Boolean)
    .join(' · ');
  const canLedger = tabs(ctx).includes('ledger');
  const canManageAccounts = permissions.includes('accounting.account.manage');
  const canDraft = permissions.includes('accounting.journal.draft');
  const accountOptions = accounts.filter((a) => {
    const needle = accountSearch.trim().toLowerCase();
    return !needle || (a.account_code + ' ' + a.account_name).toLowerCase().includes(needle) || a.id === id;
  });
  async function editAccount(accountId: string) {
    const list = await chart(branch);
    const found = list.find((a) => a.id === accountId);
    if (found) open({ kind: 'account', account: found });
  }
  function done(message: string) {
    open(undefined);
    notify(message);
    bump((n) => n + 1);
  }
  function printNow() {
    setPrinting(true);
    const label = labels[tab] ?? tab;
    window.setTimeout(() => printJob.print(label + '_' + name + '_' + day()), 0);
  }
  const cell = (r: Row, i: number, block: { title: string }) => {
    const p = r.period,
      action = p?.status === 'open' ? 'close' : 'reopen';
    const drillableAccount = i === 0 && r.account && canLedger && tab === 'trial-balance';
    return (
      <div className="books-cell">
        {i === 0 && r.state && <StatusBadge state={r.state} />}
        {drillableAccount ? (
          <button
            type="button"
            className="ui-trigger books-account-link"
            aria-label={`كشف حساب ${String(r.cells[i] ?? '')}`}
            onClick={() => ledger(r.account!)}
          >
            {r.cells[i]}
          </button>
        ) : (
          <bdi dir={isLtrToken(String(r.cells[i] ?? '')) ? 'ltr' : undefined}>{r.cells[i]}</bdi>
        )}
        {i === 1 && r.share !== undefined && <progress aria-label="نسبة الطلبات" max={1} value={r.share} />}
        {i === 0 && r.journal && (
          <button className="ui-trigger" onClick={() => open({ kind: 'details', id: r.journal! })}>
            التفاصيل
          </button>
        )}
        {i === 0 && r.account && canLedger && (
          <button className="ui-trigger" onClick={() => ledger(r.account!)}>
            كشف الحساب
          </button>
        )}
        {i === 0 && r.account && canManageAccounts && tab === 'accounts' && (
          <button className="ui-trigger" onClick={() => void editAccount(r.account!)}>
            تعديل الحساب
          </button>
        )}
        {i === 0 && p && permissions.includes('accounting.period.' + action) && (
          <Button className="quiet" onClick={() => open({ kind: 'period', period: p })}>
            {action === 'close' ? 'إقفال' : 'إعادة فتح'}
          </Button>
        )}
      </div>
    );
  };
  return (
    <>
      <form
        className="panel books-tools"
        onSubmit={(e) => {
          e.preventDefault();
          if (withDates && mode === 'accounting') {
            const problemText = rangeError(draft.from, draft.to);
            setFormError(problemText);
            if (problemText) return;
          }
          setFormError('');
          apply({ ...draft });
          go(1);
          bump((n) => n + 1);
          notify('');
        }}
      >
        {isLedger && accounts.length > 0 && (
          <>
            <SearchField label="بحث عن حساب" value={accountSearch} onChange={filterAccounts} />
            <SelectField
              label="الحساب"
              value={id}
              onChange={(v) => {
                setId(v);
                go(1);
              }}
              options={accountOptions.map((a) => ({
                value: a.id,
                label: a.account_code + ' · ' + a.account_name,
              }))}
            />
          </>
        )}
        {tab === 'journals' && (
          <SelectField
            label="حالة القيود"
            value={journalState}
            onChange={(v) => {
              setJournalState(v === 'draft' ? 'draft' : 'posted');
              go(1);
            }}
            options={[
              { value: 'posted', label: 'مرحّلة' },
              { value: 'draft', label: 'مسودات' },
            ]}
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
          <Button icon="plus" onClick={() => open({ kind: 'period', period: null })}>
            إنشاء فترة
          </Button>
        )}
        {tab === 'journals' && canDraft && (
          <Button icon="plus" onClick={() => open({ kind: 'editor' })}>
            قيد يدوي جديد
          </Button>
        )}
        {tab === 'accounts' && canManageAccounts && (
          <Button icon="plus" onClick={() => open({ kind: 'account' })}>
            حساب جديد
          </Button>
        )}
        <div className="books-buttons">
          <Button
            className="quiet"
            icon="download"
            disabled={!visible || dirty}
            onClick={() => visible && download(visible, caption, tab, name)}
          >
            تصدير Excel / CSV
          </Button>
          <Button
            className="quiet"
            icon="print"
            disabled={!visible || dirty}
            onClick={() => printNow()}
          >
            طباعة / PDF
          </Button>
        </div>
      </form>
      {isLedger && drill && (
        <div className="books-drill-banner panel" role="status">
          <span>
            <Icon name="reports" />
            كشف حركة الحساب
            {account ? ` · ${account.account_code} ${account.account_name}` : ''} — القيود المرحّلة المكوّنة
            لرصيده ضمن الفترة بالأسفل، مع الرصيد الافتتاحي لما قبلها.
          </span>
          {backTrial && tabs(ctx).includes('trial-balance') && (
            <Button className="quiet" onClick={backTrial}>
              عودة إلى ميزان المراجعة
            </Button>
          )}
        </div>
      )}
      {formError && <Notice kind="error">{formError}</Notice>}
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
                    <bdi dir="ltr" className="tabular-nums">{value}</bdi>
                  </strong>
                  <Icon name={['reports', 'clipboard', 'bank', 'orders'][i] ?? 'reports'} />
                </div>
              ))}
            </div>
          )}
          {tab === 'trial-balance' && visible.summary && (
            <>
              <FinancialKpis summary={visible.summary} fmt={formatter({ code: visible.currency, scale: visible.scale ?? 2 })} />
              <div className="books-fin-charts">
                <Panel title="هيكل الأصول" icon="bank">
                  <AssetStructureChart summary={visible.summary} fmt={formatter({ code: visible.currency, scale: visible.scale ?? 2 })} />
                </Panel>
                <Panel title="التزامات الموردين" icon="orders">
                  <SupplierObligationsChart summary={visible.summary} fmt={formatter({ code: visible.currency, scale: visible.scale ?? 2 })} />
                </Panel>
                <Panel title="التدفق النقدي · داخل مقابل خارج" icon="bank">
                  <CashFlowChart summary={visible.summary} fmt={formatter({ code: visible.currency, scale: visible.scale ?? 2 })} />
                </Panel>
              </div>
            </>
          )}
          {visible.note && (
            <div className="books-note">
              <Icon name="info" />
              {visible.note}
            </div>
          )}
          {visible.blocks.map((block) => (
            <Panel title={block.title} key={block.title} icon={mode === 'reports' ? 'reports' : 'bank'}>
              <div className={mode === 'reports' && tab === 'sales' && block.title === 'الطلبات حسب الحالة' ? 'books-report-layout' : undefined}>
                {mode === 'reports' && tab === 'sales' && block.title === 'الطلبات حسب الحالة' && (
                  <ReportBars rows={block.rows} />
                )}
                {narrow ? (
                  block.rows.length ? (
                    <ul className="books-cards" aria-label={block.title}>
                      {block.rows.map((r) => (
                        <li className={'books-card' + (r.alert ? ' books-row-alert' : '')} key={r.cells.join('|') + block.rows.indexOf(r)}>
                          {block.headers.map((label, i) => (
                            <div className="books-card-row" key={label}>
                              <span>{label}</span>
                              <div>{cell(r, i, block)}</div>
                            </div>
                          ))}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <Notice kind="empty">لا توجد نتائج للعرض.</Notice>
                  )
                ) : (
                  <DataTable
                    label={block.title}
                    empty="لا توجد نتائج للعرض."
                    rows={block.rows}
                    rowKey={(r) => r.cells.join('|') + block.rows.indexOf(r)}
                    rowClassName={(r) => r.alert ? 'books-row-alert' : undefined}
                    columns={block.headers.map((label, i) => ({
                      label,
                      cell: (r: Row) => cell(r, i, block),
                    }))}
                  />
                )}
              </div>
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
      {printing && visible && (
      <PrintShell ref={printJob.ref} size="a4-landscape">
        {(() => {
          const identity = { branchName: name };
          const title = isLedger && account
            ? '\u0643\u0634\u0641 \u062D\u0633\u0627\u0628 \u2014 ' + account.account_name
            : labels[tab] ?? tab;
          const periodLabel = withDates ? '\u0645\u0646 ' + range.from + ' \u0625\u0644\u0649 ' + range.to : day();
          const meta = [
            { label: '\u0627\u0644\u0641\u0631\u0639', value: name },
            { label: '\u0627\u0644\u0639\u0645\u0644\u0629', value: visible.currency ? currencyLabel(visible.currency) : '\u2014' },
            { label: '\u0627\u0644\u0641\u062A\u0631\u0629', value: periodLabel },
            ...(isLedger && account ? [{ label: '\u0627\u0644\u062D\u0633\u0627\u0628', value: account.account_code + ' \u2014 ' + account.account_name }] : []),
          ];
          const printCols = visible.blocks[0]?.headers.map((h, i) => ({
            header: h,
            numeric: i > 0,
            align: (i > 0 ? 'end' : 'start') as 'start' | 'end',
          })) ?? [];
          const printRows = visible.blocks.flatMap((block) =>
            block.rows.map((r) => r.cells.map((c) => String(c))),
          );
          const summary = visible.stats.map(([label, value]) => ({
            label,
            value: String(value),
          }));
          return (
            <>
              <PrintHeader identity={identity} title={title} date={periodLabel} />
              <PrintMetaGrid items={meta} />
              <PrintTable columns={printCols} rows={printRows} caption={title} />
              {summary.length > 0 && <PrintSummary rows={summary} />}
              <PrintFooter identity={identity} note={title + ' \u2014 ' + periodLabel} />
            </>
          );
        })()}
      </PrintShell>
      )}
      {dialog?.kind === 'details' && (
        <Journal
          id={dialog.id}
          branch={branch}
          branchName={name}
          permissions={permissions}
          close={() => open(undefined)}
          changed={done}
          edit={(journalId) => open({ kind: 'editor', id: journalId })}
          reverse={(journal) => open({ kind: 'reverse', journal })}
          open={(journalId) => open({ kind: 'details', id: journalId })}
        />
      )}
      {dialog?.kind === 'editor' && (
        <JournalEditor
          branch={branch}
          base={{ code: visible?.currency ?? '', scale: visible?.scale ?? 2 }}
          journalId={dialog.id}
          permissions={permissions}
          close={() => open(undefined)}
          done={done}
        />
      )}
      {dialog?.kind === 'reverse' && (
        <ReverseJournal branch={branch} journal={dialog.journal} close={() => open({ kind: 'details', id: dialog.journal.id })} done={done} />
      )}
      {dialog?.kind === 'account' && (
        <AccountEditor branch={branch} account={dialog.account} close={() => open(undefined)} done={done} />
      )}
      {dialog?.kind === 'period' && (
        <ChangePeriod
          period={dialog.period}
          branch={branch}
          name={name}
          close={() => open(undefined)}
          done={() => {
            open(undefined);
            notify('\u062A\u0645 \u062A\u062D\u062F\u064A\u062B \u0627\u0644\u0641\u062A\u0631\u0627\u062A \u0627\u0644\u0645\u062D\u0627\u0633\u0628\u064A\u0629.');
            bump((n) => n + 1);
          }}
        />
      )}
    </>
  );
}

/** Codes, numbers and dates are read left-to-right even inside Arabic text. */
function isLtrToken(value: string): boolean {
  return /^[\x00-\x7F\s]+$/.test(value) && /\d/.test(value);
}

/** One layout per viewport: tables above 820px, stacked cards at or below it. */
function useNarrowScreen(): boolean {
  const query = '(max-width: 820px)';
  const [narrow, setNarrow] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(query).matches,
  );
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia(query);
    const update = () => setNarrow(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  return narrow;
}
