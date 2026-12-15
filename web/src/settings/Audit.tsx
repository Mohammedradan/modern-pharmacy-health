import { useState, useEffect } from 'react';
import { Button, Notice, Icon } from '../ui/controls';
import { problem, sections, type Page, type Service } from './model';
const labels: Record<string, string> = {
  'auth.login': 'تسجيل دخول',
  'auth.logout': 'تسجيل خروج',
  'auth.enrollment.complete': 'اكتمال تفعيل الحساب',
  'auth.credential.changed': 'تغيير كلمة مرور',
  'staff.created': 'إنشاء موظف',
  'staff.updated': 'تعديل موظف',
  'staff.password_reset': 'إعادة تعيين كلمة مرور',
  'user.role.assigned': 'إسناد دور',
  'user.role.revoked': 'سحب دور',
  'branch.member.added': 'إضافة عضو فرع',
  'branch.member.deactivated': 'إيقاف عضوية',
  'branch.member.reactivated': 'تفعيل عضوية',
  'user.account.deactivated': 'تعطيل حساب',
  'user.account.reactivated': 'تفعيل حساب',
  'branch.created': 'إنشاء فرع',
  'branch.updated': 'تعديل فرع',
  'settings.updated': 'تعديل إعدادات',
  'role.permissions.updated': 'تعديل صلاحيات دور',
  'user.branch_context.changed': 'تغيير الفرع النشط',
  'order.submitted': 'طلب جديد',
  'order.status.changed': 'تغيير حالة طلب',
  'catalog.price.changed': 'تعديل سعر',
  'inventory.adjustment.posted': 'تسوية مخزون',
  'storefront.settings.updated': 'تعديل إعدادات المتجر',
  'customer.registration.mode_changed': 'تغيير وضع التسجيل',
};
const names = Object.fromEntries(sections.flatMap((s) => s.fields.map((f) => [f.key, f.label])));
names.currencyCode = 'العملة';
function record(value: unknown): Record<string, unknown> {
  if (value === null || value === undefined) return {};
  return typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : { value };
}
function show(v: unknown) {
  return v === undefined
    ? '—'
    : typeof v === 'boolean'
      ? v
        ? 'نعم'
        : 'لا'
      : typeof v === 'string'
        ? v || 'فارغ'
        : JSON.stringify(v);
}
export function Diff({ event: e }: { event: Page['events'][number] }) {
  const a = record(e.before),
    b = record(e.after);
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(
    (k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]),
  );
  return (
    <div className="audit-data">
      <p>
        السجل:{' '}
        <bdi>
          {e.entityType} · {e.entityId}
        </bdi>
      </p>
      {e.reason && <p>السبب: {e.reason}</p>}
      {!keys.length && <p>لا توجد فروق مسجّلة.</p>}
      {keys.map((k) => (
        <div key={k} className="pref-change">
          <strong>{Object.hasOwn(names, k) ? names[k] : k}</strong>
          <p>
            قبل: <bdi>{show(a[k])}</bdi>
          </p>
          <p>
            بعد: <bdi>{show(b[k])}</bdi>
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
      .catch((e) => {
        if (live) fail(problem(e));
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
      <p>التواريخ والأوقات بالتوقيت العالمي UTC. افتح الحدث لمراجعة الفروق.</p>
      <form
        onReset={() => apply({})}
        onSubmit={(e) => {
          e.preventDefault();
          apply(Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>);
        }}
        autoComplete="off"
      >
        <fieldset className="pref-fields audit-filters" disabled={busy}>
          <label>
            نوع الإجراء
            <input list="action-options" name="action" placeholder="رمز الإجراء" maxLength={120} />
            <datalist id="action-options">
              {Object.entries(labels).map(([k, v]) => (
                <option value={k} key={k}>
                  {v}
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
            <Button icon="search" type="submit">
              تصفية
            </Button>
            <Button className="quiet" type="reset">
              مسح
            </Button>
          </div>
        </fieldset>
      </form>
      {invalid && <Notice kind="error">تاريخ البداية بعد تاريخ النهاية.</Notice>}
      {error && (
        <Notice kind="error">
          {error}
          <Button className="quiet" onClick={() => retry((v) => v + 1)}>
            إعادة المحاولة
          </Button>
        </Notice>
      )}
      {page && !page.events.length && <Notice kind="empty">لا توجد أحداث مطابقة.</Notice>}
      {page?.events.map((e) => (
        <details key={e.id} className="audit-item">
          <summary>
            <Icon name="audit" />
            <div>
              <strong>{Object.hasOwn(labels, e.action) ? labels[e.action] : e.action}</strong>
              <small>
                <bdi>{e.action}</bdi>
              </small>
            </div>
            <div>
              {e.actorName}
              <small>{e.branchId ? e.branchName || e.branchId : 'عام · النظام'}</small>
            </div>
            <time dir="ltr">{e.occurredAt.slice(0, 19).replace('T', ' ')}</time>
          </summary>
          <Diff event={e} />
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
