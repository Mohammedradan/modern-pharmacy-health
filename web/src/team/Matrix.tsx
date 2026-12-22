import { confirmAction } from '../ui/confirm';
import { permissionNames } from './permissions';
import { useEffect, useRef, useState } from 'react';
import { Button, Icon, Notice, SearchField, SelectField } from '../ui/controls';
import { roleName, write, enc, message, type MatrixData } from './model';
const label = (code: string) => permissionNames[code] ?? code;
export function MatrixDialog({
  data,
  onClose,
  onSaved,
  initialRoleCode,
}: {
  data: MatrixData;
  onClose: () => void;
  onSaved: () => void;
  initialRoleCode?: string | undefined;
}) {
  const [code, role] = useState(
    data.roles.find((r) => r.code === initialRoleCode)?.code ??
      data.roles.find((r) => r.code === 'pharmacist')?.code ??
      data.roles[0]?.code ??
      '',
  );
  const [query, search] = useState('');
  const [scope, filter] = useState('');
  const [draft, set] = useState<string[]>();
  const [review, setReview] = useState(false);
  const [busy, wait] = useState(false);
  const [error, fail] = useState('');
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal?.();
  }, []);
  const before = data.grants[code] ?? [];
  const selected = draft ?? before;
  const added = selected.filter((v) => !before.includes(v));
  const removed = before.filter((v) => !selected.includes(v));
  const changed = added.length + removed.length;
  const editable = data.canManage && code !== 'owner' && !!data.grants[code];
  const rows = data.permissions.filter(
    (p) =>
      (!scope || scope === p.scope) &&
      [p.code, p.description, permissionNames[p.code] ?? ''].some((v) =>
        v.toLowerCase().includes(query.trim().toLowerCase()),
      ),
  );
  function reset() {
    set(undefined);
    setReview(false);
  }
  async function save() {
    if (busy || !changed) return;
    wait(true);
    fail('');
    try {
      await write('/admin/roles-matrix/' + enc(code), 'PATCH', {
        expectedPermissionCodes: before,
        permissionCodes: selected,
      });
      onSaved();
    } catch (e) {
      wait(false);
      fail(message(e));
    }
  }
  return (
    <dialog
      ref={ref}
      className="ui-dialog team-matrix-dialog"
      aria-labelledby="matrix-title"
      onClose={onClose}
      onCancel={(e) => {
        if (busy) e.preventDefault();
      }}
    >
      <div className="ui-title">
        <h2 id="matrix-title">
          <Icon name="lock" />
          {review ? 'مراجعة تغييرات الصلاحيات' : 'ضبط وتخصيص الصلاحيات'}
        </h2>
        <Button disabled={busy} icon="close" aria-label="إغلاق" onClick={() => ref.current?.close()} />
      </div>
      {review ? (
        <>
          <div className="ui-dialog-body team-matrix-review">
            <div className="team-review">
              <p>
                أنت على وشك حفظ {changed} تغيير على دور {roleName(code)}. سيُطبَّق على جميع
                الفروع فور تأكيد الحفظ.
              </p>
              <div className="team-review-cols">
                {added.length > 0 && (
                  <section>
                    <h3 className="team-review-add">سيتم منحها ({added.length})</h3>
                    <ul>
                      {added.map((c) => (
                        <li key={c}>{label(c)}</li>
                      ))}
                    </ul>
                  </section>
                )}
                {removed.length > 0 && (
                  <section>
                    <h3 className="team-review-remove">سيتم سحبها ({removed.length})</h3>
                    <ul>
                      {removed.map((c) => (
                        <li key={c}>{label(c)}</li>
                      ))}
                    </ul>
                  </section>
                )}
              </div>
            </div>
            {error && <Notice kind="error">{error}</Notice>}
          </div>
          <div className="ui-actions">
            <Button className="quiet" disabled={busy} onClick={() => setReview(false)}>
              رجوع للتعديل
            </Button>
            <Button disabled={busy} onClick={save}>
              {busy ? 'جارٍ الحفظ…' : 'تأكيد الحفظ'}
            </Button>
          </div>
        </>
      ) : (
        <>
          <div className="ui-dialog-body team-matrix-top">
            <div className="team-matrix-filters">
              <div className="team-matrix-filter">
                <span className="team-filter-caption">الدور</span>
                <SelectField
                  label="الدور"
                  value={code}
                  options={data.roles.map((r) => ({ value: r.code, label: roleName(r.code) }))}
                  onChange={async (next) => {
                    if (!changed || await confirmAction('تجاهل تعديلات الدور غير المحفوظة؟', { title: 'تجاهل التعديلات' })) {
                      reset();
                      role(next);
                    }
                  }}
                />
              </div>
              <div className="team-matrix-filter team-matrix-search">
                <span className="team-filter-caption">بحث في الصلاحيات</span>
                <SearchField label="بحث في الصلاحيات" value={query} onChange={search} />
              </div>
              <div className="team-matrix-filter">
                <span className="team-filter-caption">النطاق</span>
                <SelectField
                  label="النطاق"
                  value={scope}
                  onChange={filter}
                  options={[
                    { value: '', label: 'كل النطاقات' },
                    { value: 'branch', label: 'على مستوى الفرع' },
                    { value: 'global', label: 'على مستوى النظام' },
                  ]}
                />
              </div>
            </div>
            <div className="team-matrix-summary">
              <div className="team-matrix-summary-text">
                <strong>
                  {selected.length} من {data.permissions.length} صلاحية مفعّلة
                </strong>
                <small>
                  {code === 'owner'
                    ? 'صلاحيات المالك محمية'
                    : editable
                      ? (changed
                        ? 'لديك ' + changed + ' تغيير غير محفوظ. '
                        : 'عدّل الصلاحيات ثم اضغط حفظ لعرض المراجعة. ') +
                        (code !== 'owner' ? 'التغيير يسري على جميع الفروع.' : '')
                      : 'للقراءة فقط'}
                </small>
              </div>
              {editable && changed > 0 && (
                <Button className="quiet" disabled={busy} onClick={reset}>
                  تراجع
                </Button>
              )}
            </div>
            {error && <Notice kind="error">{error}</Notice>}
          </div>
          <div className="team-matrix-list">
            {!rows.length && <Notice kind="empty">لا توجد صلاحيات مطابقة.</Notice>}
            {rows.length > 0 && (
              <div className="team-permissions">
                {rows.map((p) => (
                  <label key={p.code} title={p.code}>
                    <input
                      type="checkbox"
                      aria-label={permissionNames[p.code] ?? p.code}
                      disabled={!editable || busy}
                      checked={selected.includes(p.code)}
                      onChange={(e) =>
                        set(
                          e.target.checked
                            ? [...selected, p.code]
                            : selected.filter((v) => v !== p.code),
                        )
                      }
                    />
                    <span className="team-perm-name">{permissionNames[p.code] ?? p.description}</span>
                    <small>{p.scope === 'global' ? 'النظام' : 'الفرع'}</small>
                  </label>
                ))}
              </div>
            )}
          </div>
          <div className="ui-actions">
            <Button className="quiet" disabled={busy} onClick={() => ref.current?.close()}>
              إلغاء
            </Button>
            {editable && (
              <Button disabled={!changed || busy} onClick={() => setReview(true)}>
                حفظ الصلاحيات
              </Button>
            )}
          </div>
        </>
      )}
    </dialog>
  );
}
