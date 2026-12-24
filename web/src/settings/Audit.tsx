import { useState, useEffect } from 'react';
import { Button, Notice, Icon } from '../ui/controls';
import { formatCurrency, formatDateTime, formatNumber } from '../lib/formatters';
import { auditEntityLabels, auditEventLabels, auditFieldLabels } from './audit-events';
import { problem, sections, type Page, type Service } from './model';
import { careStatuses, entityStatuses, offerStatuses, orderStatuses, statusLabels, ticketStatuses } from '../lib/statuses';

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
export function Audit({ service }: { service: Service }) {
  const [filters, set] = useState<Record<string, string>>({}),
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
  function apply(values: Record<string, string>) {
    if (values.to && (values.from ?? '') > values.to) {
      warn(true);
      return;
    }
    warn(false);
    next(undefined);
    set(values);
    load(undefined);
  }
  return (
    <div className="pref-card">
      <div className="pref-top">
        <h2>نشاط الفرع والأحداث العامة</h2>
        <span>للقراءة فقط</span>
        <Button className="quiet refresh-control" icon="refresh" disabled={busy} onClick={() => apply({ ...filters })}>
          تحديث السجل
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
        <fieldset className="pref-fields audit-filters" disabled={busy}>
          <label>
            نوع الإجراء
            <input list="action-options" name="action" placeholder="ابحث باسم الإجراء" maxLength={120} />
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
            <input name="actor" placeholder="الاسم أو المعرّف" maxLength={120} />
          </label>
          <label>
            نوع السجل
            <input name="entityType" placeholder="مثل app_settings" maxLength={64} />
          </label>
          <label>
            من تاريخ
            <input type="date" name="from" />
          </label>
          <label>
            إلى تاريخ
            <input type="date" name="to" />
          </label>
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
    </div>
  );
}
