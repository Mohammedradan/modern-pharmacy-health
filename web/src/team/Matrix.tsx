import { permissionDescription, permissionGroup, permissionGroups, permissionNames, permissionRisk } from './permissions';
import { useEffect, useState } from 'react';
import { Button, Icon, Notice, SearchField, SelectField } from '../ui/controls';
import { DialogActions, DialogCancel, DialogFrame } from '../ui/dialog';
import { useUnsavedChanges } from '../ui/unsaved';
import { roleName, roleVisual, write, enc, message, useTeamDialogGuard, type MatrixData } from './model';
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
  const { guard, suspended } = useTeamDialogGuard('dialog.team-matrix-dialog');
  const before = data.grants[code] ?? [];
  const selected = draft ?? before;
  const added = selected.filter((v) => !before.includes(v));
  const removed = before.filter((v) => !selected.includes(v));
  const changed = added.length + removed.length;
  useUnsavedChanges(changed > 0);
  useEffect(() => {
    if (changed) guard.mark();
    else guard.reset();
  }, [changed, guard]);
  const editable = data.canManage && code !== 'owner' && !!data.grants[code];
  const normalized = query.trim().toLowerCase();
  const matches = (p: MatrixData['permissions'][number]) =>
    (!scope || scope === p.scope) &&
    [p.code, p.description, label(p.code), permissionDescription(p.code, p.description)].some((v) =>
      v.toLowerCase().includes(normalized),
    );
  const rows = data.permissions.filter(matches);
  const groups = permissionGroups.map((group) => ({
    ...group, permissions: data.permissions.filter((p) => permissionGroup(p.code) === group.id),
  })).filter((group) => group.permissions.length > 0);
  /** Enabled/granted counts per group, so a role can be read without scrolling everything. */
  const overview = groups.map((group) => {
    const granted = group.permissions.filter((p) => selected.includes(p.code)).length;
    return { ...group, granted, total: group.permissions.length };
  });
  const sensitiveGranted = selected.filter((code) => permissionRisk(code)).length;
  const grantedTotal = data.permissions.filter((p) => selected.includes(p.code)).length;
  function setGroup(codes: readonly string[], grant: boolean) {
    const next = new Set(selected);
    for (const code of codes) {
      if (grant) next.add(code);
      else next.delete(code);
    }
    set([...next]);
  }
  function reset() {
    set(undefined);
    setReview(false);
  }
  async function chooseRole(next: string) {
    if (next === code || !(await guard.leave())) return;
    reset();
    role(next);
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
    <DialogFrame
      className="team-matrix-dialog"
      bodyClassName="team-matrix-body"
      icon="lock"
      title={review ? 'مراجعة تغييرات الصلاحيات' : 'ضبط وتخصيص الصلاحيات'}
      busy={busy}
      dismissible={!editable}
      guard={guard}
      scrollKey={review}
      onClose={() => { if (!suspended.current) onClose(); }}
      footer={
        <DialogActions>
          <span className="team-matrix-footer-status" aria-live="polite">
            {review ? 'راجع التغييرات قبل التأكيد.' : changed ? changed + ' تغيير غير محفوظ' : editable ? 'لا توجد تغييرات غير محفوظة' : 'للقراءة فقط'}
          </span>
          {review ? (
            <>
              <Button disabled={busy} onClick={save}>
                {busy ? 'جارٍ الحفظ…' : 'تأكيد الحفظ'}
              </Button>
              <Button className="quiet" disabled={busy} onClick={() => setReview(false)}>
                رجوع للتعديل
              </Button>
            </>
          ) : (
            <>
              {editable && (
                <Button disabled={!changed || busy} onClick={() => setReview(true)}>
                  حفظ الصلاحيات
                </Button>
              )}
              <DialogCancel disabled={busy}>{editable ? 'إلغاء' : 'إغلاق'}</DialogCancel>
            </>
          )}
        </DialogActions>
      }
    >
      {review ? (
        <>
          <div className="team-matrix-review">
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
        </>
      ) : (
        <>
          <div className="team-matrix-top">
            <div className="team-matrix-role-row" data-unguarded>
              <div className="team-matrix-role-title"><Icon name="lock" /><strong>اختر الدور</strong></div>
              <div className="team-matrix-roles" role="group" aria-label="اختيار الدور">
                {data.roles.map((r) => {
                  const visual = roleVisual(r.code);
                  return <button type="button" key={r.code} className={'team-matrix-role team-tone-' + visual.tone}
                    aria-pressed={code === r.code} onClick={() => void chooseRole(r.code)}>
                    <Icon name={visual.icon} /><span>{roleName(r.code)}</span>
                  </button>;
                })}
              </div>
              <div className="team-matrix-role-select">
                <SelectField label="الدور" value={code} options={data.roles.map((r) => ({ value: r.code, label: roleName(r.code) }))}
                  onChange={(next) => void chooseRole(next)} />
              </div>
            </div>
            <div className="team-matrix-filters">
              <div className="team-matrix-filter team-matrix-search">
                <span className="team-filter-caption">بحث في الصلاحيات</span>
                <SearchField label="بحث في الصلاحيات" value={query} onChange={search} placeholder="ابحث باسم الصلاحية بالعربية" />
              </div>
              <div className="team-matrix-filter" data-unguarded>
                <span className="team-filter-caption">النطاق</span>
                <SelectField label="النطاق" value={scope} onChange={filter} options={[
                  { value: '', label: 'كل النطاقات' }, { value: 'branch', label: 'على مستوى الفرع' }, { value: 'global', label: 'على مستوى النظام' },
                ]} />
              </div>
            </div>
            <div className="team-matrix-summary">
              <div className="team-matrix-summary-text">
                <strong>{grantedTotal} / {data.permissions.length} صلاحية مفعّلة</strong>
                <small>{code === 'owner' ? 'صلاحيات المالك محمية' : editable ? 'التغيير يسري على جميع الفروع. عدّل الصلاحيات ثم احفظ لعرض المراجعة.' : 'للقراءة فقط'}</small>
                {sensitiveGranted > 0 && (
                  <span className="team-matrix-sensitive">
                    <Icon name="warning" />
                    {sensitiveGranted === 1 ? 'صلاحية حساسة واحدة' : sensitiveGranted + ' صلاحيات حساسة'} ممنوحة
                  </span>
                )}
              </div>
              {editable && changed > 0 && <Button className="quiet" disabled={busy} onClick={reset}>تراجع</Button>}
            </div>
            <nav className="team-matrix-overview" aria-label="نظرة عامة على مجموعات الصلاحيات">
              {overview.map((group) => (
                <button
                  type="button"
                  key={group.id}
                  className={'team-matrix-overview-item' + (group.granted ? ' has-granted' : '')}
                  onClick={() => {
                    search('');
                    filter('');
                    const section = document.getElementById('team-group-' + group.id);
                    section?.scrollIntoView({ block: 'start', behavior: 'smooth' });
                    section?.focus({ preventScroll: true });
                  }}
                >
                  <span className={'team-tone-' + group.tone}>
                    <Icon name={group.icon} />
                  </span>
                  <span className="team-matrix-overview-copy">
                    <strong>{group.title}</strong>
                    <small>
                      {group.granted} من {group.total}
                    </small>
                  </span>
                  <span
                    className="team-matrix-overview-bar"
                    role="img"
                    aria-label={`${group.granted} من ${group.total} صلاحية ممنوحة في ${group.title}`}
                  >
                    <i style={{ inlineSize: (group.total ? (group.granted / group.total) * 100 : 0) + '%' }} />
                  </span>
                </button>
              ))}
            </nav>
            {error && <Notice kind="error">{error}</Notice>}
          </div>
          <div className="team-matrix-list">
            {!rows.length && <Notice kind="empty">لا توجد صلاحيات مطابقة.</Notice>}
            {groups.map((group) => {
              const visible = group.permissions.filter(matches).length;
              return (
                <section
                  key={group.id}
                  id={'team-group-' + group.id}
                  tabIndex={-1}
                  className="team-permission-group"
                  hidden={!visible}
                  aria-label={group.title}
                >
                  <div className="team-permission-group-head">
                    <span className={'team-permission-group-icon team-tone-' + group.tone}><Icon name={group.icon} /></span>
                    <h3>{group.title}</h3>
                    <span>
                      {group.permissions.filter((p) => selected.includes(p.code)).length} من {visible}
                    </span>
                    {editable && (
                      <span className="team-permission-group-actions">
                        <button
                          type="button"
                          disabled={busy || group.permissions.every((p) => selected.includes(p.code))}
                          onClick={() => setGroup(group.permissions.map((p) => p.code), true)}
                        >
                          منح الكل
                        </button>
                        <button
                          type="button"
                          disabled={busy || group.permissions.every((p) => !selected.includes(p.code))}
                          onClick={() => setGroup(group.permissions.map((p) => p.code), false)}
                        >
                          سحب الكل
                        </button>
                      </span>
                    )}
                  </div>
                  <div className="team-permissions">
                    {group.permissions.map((p) => {
                      const risk = permissionRisk(p.code);
                      return (
                        <label key={p.code} title={p.code} hidden={!matches(p)} className={'team-permission' + (risk ? ' team-permission-' + risk : '')}>
                          <span className={'team-permission-icon team-tone-' + group.tone}><Icon name={group.icon} /></span>
                          <span className="team-permission-copy">
                            <span className="team-perm-name">{label(p.code) === p.code ? p.description : label(p.code)}</span>
                            <small id={'team-permission-' + p.code}>{permissionDescription(p.code, p.description)}</small>
                            <span className="team-permission-meta"><span>{p.scope === 'global' ? 'النظام' : 'الفرع'}</span>{risk && <b className={'team-sensitive team-sensitive-' + risk}>{risk === 'danger' ? 'حرجة' : 'حساسة'}</b>}</span>
                          </span>
                          <input type="checkbox" role="switch" aria-label={label(p.code)} aria-describedby={'team-permission-' + p.code}
                            disabled={!editable || busy} checked={selected.includes(p.code)}
                            onChange={(e) => set(e.target.checked ? [...selected, p.code] : selected.filter((v) => v !== p.code))} />
                        </label>
                      );
                    })}
                  </div>
                </section>
              );
            })}
          </div>
        </>
      )}
    </DialogFrame>
  );
}
