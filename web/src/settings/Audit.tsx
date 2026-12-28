import { useState, useEffect } from 'react';
import { Button, Notice, Icon } from '../ui/controls';
import { formatCurrency, formatDateTime, formatNumber } from '../lib/formatters';
import { auditEntityLabels, auditEventLabels, auditFieldLabels } from './audit-events';
import { problem, sections, type Page, type Service } from './model';
import { careStatuses, entityStatuses, offerStatuses, orderStatuses, statusLabels, ticketStatuses } from '../lib/statuses';
import { PrintShell, PrintHeader, PrintFooter, PrintMetaGrid, PrintTable, usePrintJob } from '../print';
import { exportToCsv } from '../export';

const names = {
  ...auditFieldLabels,
  ...Object.fromEntries(sections.flatMap((section) => section.fields.map((field) => [field.key, field.label]))),
};
function record(value: unknown): Record<string, unknown> {
  if (value === null || value === undefined) return {};
  return typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : { value };
}
const roleValues: Record<string, string> = {
  patient: 'العميل',
  pharmacist: 'الصيدلي',
  system: 'النظام',
};
const statusValues: Record<string, string> = {
  ...statusLabels(orderStatuses),
  ...statusLabels(careStatuses),
  ...statusLabels(entityStatuses),
  ...statusLabels(offerStatuses),
  ...statusLabels(ticketStatuses),
  submitted: 'جديد',
  under_review: 'قيد المراجعة',
  accepted: 'مقبول',
  preparing: 'قيد التجهيز',
  ready: 'جاهز',
  dispatched: 'خرج للتسليم',
  delivered: 'تم التسليم',
  rejected: 'مرفوض',
  cancelled: 'ملغي',
  delivery_failed: 'تعذر التسليم',
  needs_revalidation: 'يتطلب إعادة التحقق',
  draft: 'مسودة',
  posted: 'مرحّل',
  pending: 'قيد الانتظار',
  pending_review: 'بانتظار المراجعة',
  approved: 'معتمد',
  suspended: 'موقوف',
  active: 'نشط',
  inactive: 'غير نشط',
  published: 'منشور',
  paused: 'متوقف مؤقتًا',
  open: 'مفتوح',
  closed: 'مغلق',
};
const baseAmountFields = new Set([
  'debitBaseMinor', 'creditBaseMinor', 'balanceBaseMinor', 'totalBaseMinor',
  'subledgerBaseMinor', 'glBaseMinor', 'allocationBaseMinor', 'glNetBaseMinor',
]);
type BaseCurrency = { code: string; scale: number } | undefined;
function show(key: string, value: unknown, source: Record<string, unknown>, baseCurrency?: BaseCurrency) {
  if (value === undefined) return '—';
  if (value === null) return 'غير محدد';
  if (typeof value === 'boolean') return value ? 'نعم' : 'لا';
  if (key === 'senderRole' && typeof value === 'string') return roleValues[value] ?? 'طرف غير معروف';
  if (key === 'status' && typeof value === 'string') return statusValues[value] ?? value;
  if (typeof value === 'string' && /^-?\d+$/.test(value) && (key.endsWith('Minor') || baseAmountFields.has(key))) {
    if (baseAmountFields.has(key) && baseCurrency) {
      return formatCurrency(value, baseCurrency.scale, baseCurrency.code);
    }
    const code = source.currencyCode ?? source.transactionCurrency;
    const scale = source.minorUnitScale ?? source.currencyMinorScale ?? source.scale;
    if (typeof code === 'string' && typeof scale === 'number' && Number.isInteger(scale) && scale >= 0 && scale <= 6) {
      return formatCurrency(value, scale, code);
    }
    return formatNumber(BigInt(value)) + ' (وحدة صغرى)';
  }
  if (typeof value === 'string') return value || 'فارغ';
  return JSON.stringify(value);
}

export function Diff({ event, baseCurrency }: { event: Page['events'][number]; baseCurrency?: Page['baseCurrency'] }) {
  const before = record(event.before),
    after = record(event.after);
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
    (key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]),
  );
  return (
    <div className="audit-data">
      <p>
        السجل:{' '}
        <bdi>
          {auditEntityLabels[event.entityType] ?? event.entityType} · {event.entityId}
        </bdi>
      </p>
      {event.reason && <p>السبب: {event.reason}</p>}
      {!keys.length && <p>لا توجد فروق مسجّلة.</p>}
      {keys.map((key) => (
        <div key={key} className="pref-change">
          <strong>{Object.hasOwn(names, key) ? names[key] : key}</strong>
          <p>
            قبل: <bdi>{show(key, before[key], before, baseCurrency)}</bdi>
          </p>
          <p>
            بعد: <bdi>{show(key, after[key], after, baseCurrency)}</bdi>
          </p>
        </div>
      ))}
    </div>
  );
}
/**
 * The operation types the audit trail exists for. Selecting a group sends a
 * single `actions=` list, which the platform endpoint accepts as one filter.
 */
const sensitiveGroups = [
  { code: 'sale-cancel', label: 'إلغاء فواتير البيع', actions: ['sales.sale.cancelled'] },
  { code: 'price', label: 'تعديل الأسعار', actions: ['catalog.price.changed', 'catalog.branch_price.created'] },
  { code: 'receipt', label: 'ترحيل سندات الاستلام', actions: ['inventory.receipt.posted'] },
  {
    code: 'permissions',
    label: 'تغيير صلاحيات الموظفين',
    actions: ['role.permissions.updated', 'user.role.assigned', 'user.role.revoked'],
  },
] as const;

/** `#sensitive` opens the trail already narrowed to the sensitive operations. */
const sensitiveActions = sensitiveGroups.flatMap((group) => group.actions).join(',');

export function Audit({ service }: { service: Service }) {
  const [filters, set] = useState<Record<string, string>>(() =>
      location.hash === '#sensitive' ? { actions: sensitiveActions } : {},
    ),
    [cursor, next] = useState<string>(),
    [page, load] = useState<Page>(),
    [busy, wait] = useState(true),
    [invalid, warn] = useState(false),
    [error, fail] = useState(''),
    [attempt, retry] = useState(0);
  useEffect(() => {
    let live = true;
    wait(true);
    fail('');
    service
      .logs(filters, cursor)
      .then((result) => {
        if (live)
          load((previous) =>
            cursor && previous ? { ...result, events: [...previous.events, ...result.events] } : result,
          );
      })
      .catch((cause) => {
        if (live) fail(problem(cause));
      })
      .finally(() => {
        if (live) wait(false);
      });
    return () => {
      live = false;
    };
  }, [filters, cursor, service, attempt]);
  function apply(input: Record<string, string>) {
    if (input.to && (input.from ?? '') > input.to) {
      warn(true);
      return;
    }
    // Empty controls are not filters, and `action`/`actions` are mutually
    // exclusive on the server, so a typed action wins over a selected group.
    const values = Object.fromEntries(
      Object.entries(input)
        .map(([key, value]) => [key, value.trim()] as const)
        .filter(([, value]) => value),
    );
    if (values.action) delete values.actions;
    warn(false);
    next(undefined);
    set(values);
    load(undefined);
  }
  const grouped = (filters.actions ?? '').split(',').filter(Boolean);
  function toggleGroup(actions: readonly string[]) {
    const chosen = new Set(grouped);
    const remove = actions.every((code) => chosen.has(code));
    for (const code of actions) {
      if (remove) chosen.delete(code);
      else chosen.add(code);
    }
    const nextFilters = { ...filters };
    if (chosen.size) nextFilters.actions = [...chosen].join(',');
    else delete nextFilters.actions;
    apply(nextFilters);
  }
  const printJob = usePrintJob();
  const [printing, setPrinting] = useState(false);

  function exportAuditCsv() {
    if (!page?.events.length) return;
    const today = new Date().toISOString().slice(0, 10);
    const filterNote = Object.entries(filters).map(([k, v]) => k + ': ' + v).join(' | ') || '\u0643\u0644 \u0627\u0644\u0623\u062D\u062F\u0627\u062B';
    exportToCsv({
      title: '\u0633\u062C\u0644 \u0627\u0644\u062A\u062F\u0642\u064A\u0642',
      metadata: [
        { label: '\u0646\u0637\u0627\u0642 \u0627\u0644\u062A\u0635\u0641\u064A\u0629', value: filterNote },
      ],
      columns: ['\u0627\u0644\u062A\u0627\u0631\u064A\u062E', '\u0627\u0644\u0625\u062C\u0631\u0627\u0621', '\u0627\u0644\u0645\u0646\u0641\u0651\u0630', '\u0646\u0648\u0639 \u0627\u0644\u0633\u062C\u0644', '\u0627\u0644\u0645\u0639\u0631\u0651\u0641', '\u0627\u0644\u0641\u0631\u0639'],
      rows: page.events.map((e) => [
        formatDateTime(e.occurredAt, { dateStyle: 'short', timeStyle: 'short' }, 'Asia/Aden'),
        auditEventLabels[e.action] ?? e.action,
        e.actorName,
        auditEntityLabels[e.entityType] ?? e.entityType,
        e.entityId,
        e.branchName || (e.branchId ? e.branchId : '\u0639\u0627\u0645'),
      ]),
    }, '\u0633\u062C\u0644_\u0627\u0644\u062A\u062F\u0642\u064A\u0642', '\u0627\u0644\u0641\u0631\u0639', today);
  }

  function printAudit() {
    setPrinting(true);
    window.setTimeout(() => printJob.print('\u0633\u062C\u0644_\u0627\u0644\u062A\u062F\u0642\u064A\u0642_' + new Date().toISOString().slice(0, 10)), 0);
  }

  return (
    <div className="pref-card">
      <div className="pref-top">
        <h2>نشاط الفرع والأحداث العامة</h2>
        <span>للقراءة فقط</span>
        <Button className="quiet refresh-control" icon="refresh" disabled={busy} onClick={() => apply({ ...filters })}>
          تحديث السجل
        </Button>
        <Button className="quiet" icon="download" disabled={busy || !page?.events.length} onClick={exportAuditCsv}>
          تصدير Excel / CSV
        </Button>
        <Button className="quiet" icon="print" disabled={busy || !page?.events.length} onClick={printAudit}>
          طباعة / PDF
        </Button>
      </div>
      <p>التواريخ والأوقات بتوقيت عدن. افتح الحدث لمراجعة الفروق المسجّلة.</p>
      <form
        onReset={() => apply({})}
        onSubmit={(event) => {
          event.preventDefault();
          apply(Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>);
        }}
        autoComplete="off"
      >
        <fieldset className="audit-groups" disabled={busy}>
          <legend>مجموعات العمليات الحساسة</legend>
          {sensitiveGroups.map((group) => {
            const active = group.actions.every((code) => grouped.includes(code));
            return (
              <Button
                key={group.code}
                type="button"
                className={'quiet audit-group' + (active ? ' is-active' : '')}
                aria-pressed={active}
                onClick={() => toggleGroup(group.actions)}
              >
                {group.label}
                <span>{group.actions.length}</span>
              </Button>
            );
          })}
        </fieldset>
        {/* Remounting on an applied filter keeps the uncontrolled inputs in step
            with the chips and with the reset action. */}
        <fieldset
          key={JSON.stringify(filters)}
          className="pref-fields audit-filters"
          disabled={busy}
        >
          <label>
            نوع الإجراء
            <input
              list="action-options"
              name="action"
              placeholder="ابحث باسم الإجراء"
              maxLength={120}
              defaultValue={filters.action ?? ''}
            />
            <datalist id="action-options">
              {Object.entries(auditEventLabels).map(([key, label]) => (
                <option value={key} key={key}>
                  {label}
                </option>
              ))}
            </datalist>
          </label>
          <label>
            منفّذ الإجراء
            <input
              list="actor-options"
              name="actor"
              placeholder="الاسم أو المعرّف"
              maxLength={120}
              defaultValue={filters.actor ?? ''}
            />
            <datalist id="actor-options">
              {[...new Set((page?.events ?? []).map((event) => event.actorName))].map((name) => (
                <option value={name} key={name} />
              ))}
            </datalist>
          </label>
          <label>
            نوع السجل
            <input
              name="entityType"
              placeholder="مثل app_settings"
              maxLength={64}
              defaultValue={filters.entityType ?? ''}
            />
          </label>
          <label>
            من تاريخ
            <input type="date" name="from" defaultValue={filters.from ?? ''} />
          </label>
          <label>
            إلى تاريخ
            <input type="date" name="to" defaultValue={filters.to ?? ''} />
          </label>
          {filters.actions && <input type="hidden" name="actions" value={filters.actions} />}
          <div className="pref-actions">
            <Button icon="search" type="submit">تصفية</Button>
            <Button className="quiet" type="reset">مسح</Button>
          </div>
        </fieldset>
      </form>
      {invalid && <Notice kind="error">تاريخ البداية بعد تاريخ النهاية.</Notice>}
      {error && (
        <Notice kind="error">
          {error}
          <Button className="quiet" onClick={() => retry((value) => value + 1)}>إعادة المحاولة</Button>
        </Notice>
      )}
      {page && !page.events.length && <Notice kind="empty">لا توجد أحداث مطابقة.</Notice>}
      {page?.events.map((event) => (
        <details key={event.id} className="audit-item">
          <summary>
            <Icon name="audit" />
            <div>
              <strong title={event.action}>{auditEventLabels[event.action] ?? 'حدث غير مصنّف'}</strong>
              <small>{auditEntityLabels[event.entityType] ?? 'سجل المنصة'}</small>
            </div>
            <div>
              {event.actorName}
              <small>{event.branchId ? event.branchName || event.branchId : 'عام · النظام'}</small>
            </div>
            <time dateTime={event.occurredAt} title="بتوقيت عدن">
              {formatDateTime(event.occurredAt, { dateStyle: 'medium', timeStyle: 'short' }, 'Asia/Aden')}
            </time>
          </summary>
          <Diff event={event} baseCurrency={page?.baseCurrency} />
        </details>
      ))}
      {busy ? (
        <Notice kind="loading">تحميل الأحداث…</Notice>
      ) : (
        page?.nextCursor && <Button onClick={() => next(page.nextCursor!)}>عرض المزيد</Button>
      )}
      {printing && (
      <PrintShell ref={printJob.ref} size="a4-landscape">
        <PrintHeader identity={{ branchName: '\u0627\u0644\u0641\u0631\u0639' }} title={'\u0633\u062C\u0644 \u0627\u0644\u062A\u062F\u0642\u064A\u0642'} />
        <PrintMetaGrid items={[
          { label: '\u0646\u0637\u0627\u0642 \u0627\u0644\u062A\u0635\u0641\u064A\u0629', value: Object.entries(filters).map(([k, v]) => k + ': ' + v).join(' | ') || '\u0643\u0644 \u0627\u0644\u0623\u062D\u062F\u0627\u062B' },
          { label: '\u0639\u062F\u062F \u0627\u0644\u0623\u062D\u062F\u0627\u062B', value: String(page?.events.length ?? 0) },
        ]} />
        <PrintTable
          caption={'\u0633\u062C\u0644 \u0627\u0644\u062A\u062F\u0642\u064A\u0642'}
          columns={[
            { header: '\u0627\u0644\u062A\u0627\u0631\u064A\u062E \u0648\u0627\u0644\u0648\u0642\u062A' },
            { header: '\u0627\u0644\u0625\u062C\u0631\u0627\u0621' },
            { header: '\u0627\u0644\u0645\u0646\u0641\u0651\u0630' },
            { header: '\u0646\u0648\u0639 \u0627\u0644\u0633\u062C\u0644' },
            { header: '\u0627\u0644\u0645\u0639\u0631\u0651\u0641' },
            { header: '\u0627\u0644\u0641\u0631\u0639' },
          ]}
          rows={(page?.events ?? []).map((e) => [
            formatDateTime(e.occurredAt, { dateStyle: 'short', timeStyle: 'short' }, 'Asia/Aden'),
            auditEventLabels[e.action] ?? e.action,
            e.actorName,
            auditEntityLabels[e.entityType] ?? e.entityType,
            e.entityId,
            e.branchName || (e.branchId ? e.branchId : '\u0639\u0627\u0645'),
          ])}
        />
        <PrintFooter identity={{ branchName: '\u0627\u0644\u0641\u0631\u0639' }} note={'\u0633\u062C\u0644 \u0627\u0644\u062A\u062F\u0642\u064A\u0642'} />
      </PrintShell>
      )}
    </div>
  );
}
