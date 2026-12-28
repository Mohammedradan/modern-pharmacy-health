import { useEffect, useMemo, useState } from 'react';
import { Button, Icon, Notice } from '../ui/controls';
import { DataTable, Panel } from '../ui/data';
import { useUnsavedChanges } from '../ui/unsaved';
import { getErrorMessage, isApiError } from '../lib/errors';
import { ReportsFilters } from './ReportsFilters';
import { ColumnsDialog, DetailsDialog } from './ReportsDialogs';
import { ReportsPrintHeader } from './ReportsPrintHeader';
import { useNarrowReports } from './use-narrow-reports';
import { readReportsDashboard, type ReportsDashboard } from './reports-dashboard';
import { CategoryDonutChart, ReportsKpiStrip, SalesTrendChart, TopMovingChart } from './ReportsCharts';
import { csvMatrix, reportFileName, saveCsv, toCsv } from './reports-csv';
import { PrintShell, PrintHeader as PrintDocHeader, PrintFooter, PrintMetaGrid, PrintTable, PrintSummary, usePrintJob } from '../print';
import { exportToCsv } from '../export';
import {
  buildSheet,
  defaultFilters,
  describeFilters,
  emptyOptions,
  filterKeys,
  filterProblem,
  hasNarrowing,
  isoDay,
  readReport,
  reportTabs,
  tabHints,
  tabLabels,
  visibleSheet,
  type FilterOptions,
  type ReportBlock,
  type ReportCell,
  type ReportFilters,
  type ReportSheet,
  type ReportTab,
} from './reports-model';
import './reports.css';

type Loaded = {
  key: string;
  tab: ReportTab;
  sheet: ReportSheet;
  options: FilterOptions;
  pharmacyName: string;
  extractedAt: string;
};

type DialogState = { kind: 'columns' } | { kind: 'details'; title: string };

function problemOf(error: unknown): string {
  if (isApiError(error)) {
    if (error.status === 403) return 'لا تملك صلاحية عرض هذا التقرير.';
    if (error.code === 'MIXED_CURRENCY') return 'يتضمن التقرير عملات مختلفة؛ لا يمكن جمعها في مبلغ واحد.';
    if (error.code === 'INVALID_FILTER') return 'أحد الفلاتر المختارة لم يعد متاحًا. أعد التعيين ثم أعد المحاولة.';
    if (error.status === 409) return 'تغيّر الفرع أو الحساب. أعد تحميل الصفحة ثم أعد المحاولة.';
  }
  return getErrorMessage(error, 'تعذّر تحميل بيانات التقرير. حدّث الصفحة ثم أعد المحاولة.');
}

function MovementBadge({ cell }: { cell: ReportCell }) {
  const icon = cell.direction === 'in' ? 'download' : cell.direction === 'out' ? 'arrow' : 'refresh';
  return (
    <span className="reports-move-badge" data-direction={cell.direction}>
      <Icon name={icon} />
      {cell.text}
    </span>
  );
}

function filtersEqual(a: ReportFilters, b: ReportFilters) {
  return filterKeys.every((key) => a[key] === b[key]) &&
    a.from === b.from && a.to === b.to && a.branchId === b.branchId;
}

/**
 * Reports and analytics: five read-only report types over the existing
 * `/api/v1/admin/reports` contract, one filter bar, a clean print sheet and an
 * Excel-safe CSV export. It never writes and never asks for a permission the
 * viewer does not already hold.
 */
export function ReportsScreen({
  branch,
  name,
  permissions,
  branches,
}: {
  branch: string;
  name: string;
  permissions: string[];
  branches: { id: string; name: string }[];
}) {
  const canRead = permissions.includes('reports.read');
  const today = isoDay();
  const [tab, setTab] = useState<ReportTab>('sales');
  const [applied, setApplied] = useState<ReportFilters>(() => defaultFilters(branch, today));
  const [draft, setDraft] = useState<ReportFilters>(applied);
  const [loaded, setLoaded] = useState<Loaded>();
  const [dashboardState, setDashboardState] = useState<{ key: string; data?: ReportsDashboard; failed?: boolean }>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [hidden, setHidden] = useState<string[]>([]);
  const [dialog, setDialog] = useState<DialogState>();
  const narrow = useNarrowReports();
  const printJob = usePrintJob();
  const [printing, setPrinting] = useState(false);

  const problem = filterProblem(draft, today);
  const dirty = !filtersEqual(draft, applied);
  useUnsavedChanges(dirty, {
    title: 'فلاتر لم تُطبَّق بعد',
    message: 'لديك فلاتر لم تُطبَّق على التقرير. مغادرة الصفحة ستتجاهلها.',
    confirmLabel: 'تجاهل الفلاتر',
    cancelLabel: 'متابعة التعديل',
  });

  const key = useMemo(
    () => JSON.stringify([applied, tab]),
    [applied, tab],
  );

  const appliedKey = useMemo(() => JSON.stringify(applied), [applied]);

  useEffect(() => {
    if (!canRead) return;
    const controller = new AbortController();
    readReportsDashboard(applied, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setDashboardState({ key: appliedKey, data });
      })
      .catch(() => {
        if (!controller.signal.aborted) setDashboardState({ key: appliedKey, failed: true });
      });
    return () => controller.abort();
  }, [applied, appliedKey, canRead]);

  useEffect(() => {
    if (!canRead) return;
    const controller = new AbortController();
    setBusy(true);
    readReport(applied, tab, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        setLoaded({
          key,
          tab,
          sheet: buildSheet(result),
          options: result.options,
          pharmacyName: result.meta.pharmacyName ?? '',
          extractedAt: new Date().toISOString(),
        });
        setError('');
      })
      .catch((cause) => {
        if (controller.signal.aborted) return;
        setError(problemOf(cause));
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, [applied, tab, canRead, key]);

  const dashboard = dashboardState?.key === appliedKey ? dashboardState.data : undefined;
  const dashboardFailed = dashboardState?.key === appliedKey && dashboardState.failed === true;
  const current = loaded?.key === key ? loaded : undefined;
  const options = current?.options ?? emptyOptions;
  const sheet = current ? visibleSheet(current.sheet, hidden) : undefined;
  const filterLabels = describeFilters(applied, options, branches);

  // A preview dialog must never outlive the section it shows.
  useEffect(() => {
    if (dialog?.kind !== 'details') return;
    if (!sheet?.blocks.some((block) => block.title === dialog.title)) setDialog(undefined);
  }, [dialog, sheet]);

  function apply() {
    if (problem) return;
    setApplied({ ...draft });
  }

  function reset() {
    const fresh = defaultFilters(branch, today);
    setDraft(fresh);
    setApplied(fresh);
    setHidden([]);
  }

  function exportCsv() {
    if (!sheet) return;
    saveCsv(toCsv(csvMatrix(sheet, { includeStats: true })), reportFileName(tabLabels[tab], applied));
  }

  function printNow() {
    if (!current) return;
    setPrinting(true);
    const filename = tabLabels[current.tab].replace(/\s+/g, '-') + '_' + name + '_' + new Date().toISOString().slice(0, 10);
    window.setTimeout(() => printJob.print(filename), 0);
  }

  const previewBlock = sheet?.blocks.find((block) => block.title === (dialog?.kind === 'details' ? dialog.title : ''));

  return (
    <div className="reports">
      {current && (
        <ReportsPrintHeader
          pharmacyName={current.pharmacyName}
          branchName={name}
          reportTitle={'التقارير والتحليلات · ' + tabLabels[current.tab]}
          filterLabels={filterLabels}
          extractedAt={current.extractedAt}
        />
      )}

      <header className="reports-head">
        <div>
          <h1>التقارير والتحليلات</h1>
          <small className="ui-page-meta">
            <Icon name="pin" />
            {name}
          </small>
        </div>
        <div className="reports-actions">
          <Button
            className="quiet"
            icon="settings"
            onClick={() => setDialog({ kind: 'columns' })}
            disabled={!current}
          >
            تخصيص الأقسام
          </Button>
          <Button className="quiet" icon="download" onClick={exportCsv} disabled={!sheet || busy}>
            تصدير Excel / CSV
          </Button>
          <Button icon="print" onClick={printNow} disabled={!sheet || busy}>
            طباعة / PDF
          </Button>
        </div>
      </header>

      <div className="reports-tabs ui-tabs" role="group" aria-label="أنواع التقارير">
        {reportTabs.map((item) => (
          <button
            key={item}
            type="button"
            aria-pressed={item === tab}
            onClick={() => setTab(item)}
          >
            {tabLabels[item]}
          </button>
        ))}
      </div>
      <p className="reports-hint reports-tab-hint">{tabHints[tab]}</p>

      {canRead ? (
        <>
          <ReportsFilters
            branches={branches}
            draft={draft}
            applied={applied}
            options={options}
            problem={problem}
            busy={busy}
            onChange={setDraft}
            onApply={apply}
            onReset={reset}
          />

          {dashboard ? (
            <>
              <ReportsKpiStrip dashboard={dashboard} />
              <section className="reports-charts" aria-label="رسوم بيانية لأداء الفترة">
                <Panel title="مسار المبيعات" icon="reports">
                  <SalesTrendChart dashboard={dashboard} />
                </Panel>
                <Panel title="الأصناف الأكثر والأقل حركة" icon="inventory">
                  <TopMovingChart dashboard={dashboard} />
                </Panel>
                <Panel title="توزيع المبيعات حسب التصنيف" icon="reports">
                  <CategoryDonutChart dashboard={dashboard} />
                </Panel>
              </section>
            </>
          ) : dashboardFailed ? (
            <Notice kind="empty">تعذّر تحميل مؤشرات الأداء والرسوم البيانية لهذه الفترة. جداول التقرير بالأسفل ما تزال متاحة.</Notice>
          ) : (
            <Notice kind="loading">تحميل مؤشرات الأداء والرسوم البيانية…</Notice>
          )}

          {error ? (
            <Notice kind="error">{error}</Notice>
          ) : !sheet ? (
            <Notice kind="loading">تحميل التقرير…</Notice>
          ) : (
            <div className="reports-result" aria-busy={busy || undefined}>
              {sheet.stats.length > 0 && (
                <section className="reports-stats" aria-label="مؤشرات التقرير">
                  {sheet.stats.map((stat) => (
                    <article className="reports-stat" key={stat.label} data-tone={stat.tone ?? 'neutral'}>
                      <span>{stat.label}</span>
                      <strong>
                        <bdi dir={stat.value.isCode ? 'ltr' : undefined}>{stat.value.text}</bdi>
                      </strong>
                    </article>
                  ))}
                </section>
              )}

              {sheet.blocks.map((block) => (
                <Panel title={block.title} icon="reports" key={block.title}>
                  <div className="reports-block-bar">
                    <span>{block.rows.length} صفًا</span>
                    <Button
                      className="quiet"
                      icon="eye"
                      onClick={() => setDialog({ kind: 'details', title: block.title })}
                      disabled={block.rows.length === 0}
                    >
                      معاينة كاملة
                    </Button>
                  </div>
                  {block.rows.length === 0 ? (
                    <Notice kind="empty">لا توجد نتائج مطابقة للفلاتر المطبّقة.</Notice>
                  ) : narrow ? (
                    <ul className="reports-cards" aria-label={block.title}>
                      {block.rows.map((row, rowIndex) => (
                        <li className="reports-card" key={rowIndex}>
                          {block.headers.map((header, cellIndex) => {
                            const cell = row[cellIndex];
                            return (
                              <div className="reports-card-row" key={header}>
                                <span>{header}</span>
                                <div>
                                  {cell?.direction ? (
                                    <MovementBadge cell={cell} />
                                  ) : (
                                    <bdi dir={cell?.isCode ? 'ltr' : undefined}>{cell?.text ?? '—'}</bdi>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <DataTable<ReportCell[]>
                      label={block.title}
                      empty="لا توجد نتائج مطابقة للفلاتر المطبّقة."
                      rows={block.rows}
                      rowKey={(row) => row.map((cell) => cell.text).join('|')}
                      columns={block.headers.map((header, index) => ({
                        label: header,
                        cell: (row) => {
                          const cell = row[index];
                          return cell?.direction ? (
                            <MovementBadge cell={cell} />
                          ) : (
                            <bdi dir={cell?.isCode ? 'ltr' : undefined}>{cell?.text ?? '—'}</bdi>
                          );
                        },
                      }))}
                    />
                  )}
                </Panel>
              ))}

              {sheet.notes.length > 0 && (
                <ul className="reports-notes">
                  {sheet.notes.map((note) => (
                    <li key={note}>
                      <Icon name="info" />
                      {note}
                    </li>
                  ))}
                </ul>
              )}
              {hasNarrowing(applied) && (
                <p className="reports-hint">
                  <Icon name="info" />
                  التقرير مقيّد بفلاتر مطبّقة؛ أعد التعيين لعرض كل بيانات الفرع.
                </p>
              )}
            </div>
          )}
        </>
      ) : (
        <Notice kind="error">لا تملك صلاحية عرض تقارير الفرع. تواصل مع مدير النظام لطلب صلاحية عرض التقارير.</Notice>
      )}

      {current && printing && (
        <PrintShell ref={printJob.ref} size="a4-landscape">
          <PrintDocHeader
            identity={{ pharmacyName: current.pharmacyName, branchName: name }}
            title={'\u0627\u0644\u062A\u0642\u0627\u0631\u064A\u0631 \u0648\u0627\u0644\u062A\u062D\u0644\u064A\u0644\u0627\u062A \u00B7 ' + tabLabels[current.tab]}
            date={filterLabels[0] ?? ''}
          />
          <PrintMetaGrid items={[
            { label: '\u0627\u0644\u0641\u0631\u0639', value: name },
            ...filterLabels.slice(1).map((label) => ({ label: '\u0641\u0644\u062A\u0631', value: label })),
            { label: '\u0648\u0642\u062A \u0627\u0644\u0627\u0633\u062A\u062E\u0631\u0627\u062C', value: current.extractedAt },
          ]} />
          {current.sheet.blocks.map((block) => (
            <div key={block.title}>
              <h3 style={{ marginBlockStart: '8pt', fontWeight: 800 }}>{block.title}</h3>
              <PrintTable
                columns={block.headers.map((h, i) => ({ header: h, numeric: i > 0, align: i > 0 ? 'end' as const : 'start' as const }))}
                rows={block.rows.map((row) => row.map((cell) => cell?.text ?? '\u2014'))}
                caption={block.title}
              />
            </div>
          ))}
          {current.sheet.stats.length > 0 && (
            <PrintSummary rows={current.sheet.stats.map((s) => ({ label: s.label, value: s.value.text }))} />
          )}
          <PrintFooter
            identity={{ pharmacyName: current.pharmacyName, branchName: name }}
            note={tabLabels[current.tab] + ' \u2014 ' + filterLabels[0]}
          />
        </PrintShell>
      )}

      {dialog?.kind === 'columns' && current && (
        <ColumnsDialog
          blocks={current.sheet.blocks.map((block) => ({ title: block.title, rows: block.rows.length }))}
          hidden={hidden}
          onToggle={(title) =>
            setHidden((list) => (list.includes(title) ? list.filter((item) => item !== title) : [...list, title]))
          }
          onShowAll={() => setHidden([])}
          onClose={() => setDialog(undefined)}
        />
      )}
      {dialog?.kind === 'details' && previewBlock && (
        <DetailsDialog block={previewBlock as ReportBlock} onClose={() => setDialog(undefined)} />
      )}
    </div>
  );
}

export default ReportsScreen;
