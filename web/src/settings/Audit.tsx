import { useState, useEffect } from 'react';
import { Button, Notice, Icon } from '../ui/controls';
import { formatDateTime } from '../lib/formatters';
import { auditEntityLabels, auditEventLabels, auditFieldLabels } from './audit-events';
import { problem, sections, type Page, type Service } from './model';

const names = {
  ...auditFieldLabels,
  ...Object.fromEntries(sections.flatMap((section) => section.fields.map((field) => [field.key, field.label]))),
};
function record(value: unknown): Record<string, unknown> {
  if (value === null || value === undefined) return {};
  return typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : { value };
}
function show(value: unknown) {
  return value === undefined
    ? '—'
    : typeof value === 'boolean'
      ? value ? 'نعم' : 'لا'
      : typeof value === 'string'
        ? value || 'فارغ'
        : JSON.stringify(value);
}
export function Diff({ event }: { event: Page['events'][number] }) {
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
            قبل: <bdi>{show(before[key])}</bdi>
          </p>
          <p>
            بعد: <bdi>{show(after[key])}</bdi>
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
        <Button className="quiet" icon="refresh" disabled={busy} onClick={() => apply({ ...filters })}>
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
              <strong>{auditEventLabels[event.action] ?? event.action}</strong>
              <small><bdi>{event.action}</bdi></small>
            </div>
            <div>
              {event.actorName}
              <small>{event.branchId ? event.branchName || event.branchId : 'عام · النظام'}</small>
            </div>
            <time dateTime={event.occurredAt} title="بتوقيت عدن">
              {formatDateTime(event.occurredAt, { dateStyle: 'medium', timeStyle: 'short' }, 'Asia/Aden')}
            </time>
          </summary>
          <Diff event={event} />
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
