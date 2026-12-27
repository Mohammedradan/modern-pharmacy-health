import { useEffect, useRef, useState } from 'react';
import { Button, Icon, Notice, SearchField, SelectField } from '../ui/controls';
import { DialogActions, DialogCancel, DialogFrame } from '../ui/dialog';
import { DataTable, Pagination } from '../ui/data';
import type { Workspace } from '../dashboard';
import { isApiError } from '../lib/errors';
import { formatDate } from '../lib/formatters';
import { pageTitleForPath } from '../lib/page-titles';
import {
  branchChange,
  branchEditor,
  enabled,
  memberActions,
  message,
  profile,
  readBranches,
  readMatrix,
  readStaff,
  roleName,
  roleOrder,
  roleVisual,
  staffRoleFilterOptions,
  useTeamDialogGuard,
  type Action,
  type Branch,
  type Member,
  type MatrixData,
  type TeamData,
} from './model';
import { MatrixDialog } from './Matrix';
import './team.css';
type Editor = { action?: Action; member?: Member };
function Status({ active, account = false }: { active: boolean; account?: boolean }) {
  return (
    <span className={'team-status ' + (active ? 'is-active' : account ? 'off' : 'is-paused')}>
      <i aria-hidden="true" />
      {account ? (active ? 'نشط' : 'معطّل') : (active ? 'نشطة' : 'موقوفة')}
    </span>
  );
}
function RoleChips({
  codes,
  onPick,
}: {
  codes: readonly string[];
  onPick?: ((code: string) => void) | undefined;
}) {
  if (!codes.length) return <span className="team-no-role">بدون دور</span>;
  return (
    <div className="team-role-chips">
      {codes.map((code) => {
        const visual = roleVisual(code);
        return onPick ? (
          <button
            type="button"
            className={'team-role-chip is-action team-tone-' + visual.tone}
            key={code}
            title={'عرض صلاحيات ' + roleName(code)}
            aria-label={'عرض صلاحيات ' + roleName(code)}
            onClick={() => onPick(code)}
          >
            <Icon name={visual.icon} />
            <span>{roleName(code)}</span>
          </button>
        ) : (
          <span className={'team-role-chip team-tone-' + visual.tone} key={code}>
            <Icon name={visual.icon} />
            {roleName(code)}
          </span>
        );
      })}
    </div>
  );
}

function TeamDialog({
  editor,
  context,
  actions,
  close,
  saved,
  viewPermissions,
  staff,
}: {
  editor: Editor;
  context: string;
  actions: Action[];
  close: () => void;
  saved: () => void;
  viewPermissions?: ((roleCode: string) => void) | undefined;
  staff: boolean;
}) {
  const { member } = editor;
  const [action, choose] = useState(editor.action);
  const inProgress = useRef(false);
  const { guard, suspended, confirm } = useTeamDialogGuard(staff ? 'dialog.team-dialog' : '');
  const [busy, wait] = useState(false),
    [error, fail] = useState(''),
    [locked, lock] = useState(false);
  const roles = actions.filter((item) => item.group === 'roles');
  const routine = actions.filter((item) => item.group === 'routine');
  const danger = actions.filter((item) => item.group === 'danger');
  async function send(item: Action, values: FormData) {
    if (inProgress.current || locked) return;
    inProgress.current = true;
    try {
      if (member && item.destructive) {
        const role = values.get('roleCode');
        const accepted = await confirm(
          [member.displayName, item.note, role ? 'الدور: ' + roleName(String(role)) : '', context].filter(Boolean).join('\n'),
          { title: item.title, confirmLabel: item.title, cancelLabel: 'إلغاء', destructive: true },
        );
        if (!accepted) return;
      }
      wait(true);
      fail('');
      await item.send(values);
      guard.reset();
      saved();
    } catch (e) {
      wait(false);
      fail(message(e));
      lock(isApiError(e) && (!e.status || e.status >= 500 || e.code === 'ROLE_CHANGED'));
    } finally {
      inProgress.current = false;
    }
  }
  const actionButton = (item: Action) => (
    <Button
      key={item.title}
      className={'quiet' + (item.group === 'danger' && item.destructive ? ' team-danger-action' : '') +
        (item.title === 'سحب دور' ? ' team-role-revoke' : '')}
      icon={item.icon ?? ''}
      disabled={busy}
      onClick={() => item.fields ? choose(item) : void send(item, new FormData())}
    >
      {item.title}
    </Button>
  );
  return (
    <DialogFrame
      className={'team-dialog' + (staff ? ' team-staff-dialog' : '')}
      title={action?.title ?? member?.displayName}
      icon={member ? 'user' : 'clipboard'}
      busy={busy}
      dismissible={!action}
      guard={guard}
      scrollKey={action}
      onClose={() => { if (!suspended.current) close(); }}
      headerAction={
        action &&
        member && (
          <Button
            className="quiet team-back-btn"
            disabled={busy}
            icon="arrow"
            aria-label="رجوع لتفاصيل الموظف"
            onClick={async () => {
              if (!(await guard.leave())) return;
              fail('');
              lock(false);
              choose(undefined);
            }}
          />
        )
      }
    >
      {!action && member ? (
        <div className="team-dialog-body">
          <dl className="team-detail-list">
            <div className="team-detail-identity">
              <dt>الفرع والهوية</dt>
              <dd>
                <div className="team-identity">
                  <span className="team-identity-avatar" aria-hidden="true">{member.displayName[0] || <Icon name="user" />}</span>
                  <div className="team-identity-name">
                    <strong>{member.displayName}</strong>
                    <span><Icon name="pin" />{context || '—'}</span>
                  </div>
                  <div className="team-identity-statuses">
                    <span><small>حالة الحساب</small><Status active={member.accountActive} account /></span>
                    <span><small>عضوية الفرع</small><Status active={member.memberActive} /></span>
                  </div>
                </div>
              </dd>
            </div>
            <div>
              <dt>الهاتف</dt>
              <dd>{member.phone ? <bdi dir="ltr">{member.phone}</bdi> : '—'}</dd>
            </div>
            <div>
              <dt>البريد</dt>
              <dd>{member.email ? <bdi dir="ltr">{member.email}</bdi> : '—'}</dd>
            </div>
            <div>
              <dt>تاريخ العضوية</dt>
              <dd>{formatDate(member.assignedAt)}</dd>
            </div>
          </dl>
          <section className="team-detail-roles" aria-label="أدوار الفرع">
            <div className="team-detail-roles-head">
              <h3><Icon name="lock" />أدوار الفرع</h3>
              <span className="team-role-count">{member.roleCodes.length}</span>
            </div>
            <RoleChips codes={member.roleCodes} onPick={viewPermissions} />
            {viewPermissions && member.roleCodes.length > 0 && (
              <small className="team-roles-hint">اضغط على الدور لعرض صلاحياته</small>
            )}
            {roles.length > 0 && <div className="team-role-actions">{roles.map(actionButton)}</div>}
          </section>
          {routine.length > 0 && (
            <section className="team-routine" aria-label="إجراءات الموظف">
              <h3><Icon name="edit" />إجراءات الموظف</h3>
              <div className="team-choices">{routine.map(actionButton)}</div>
            </section>
          )}
          {danger.length > 0 && (
            <section className="team-danger-zone" aria-label="منطقة الإجراءات الحساسة">
              <div className="team-danger-heading">
                <Icon name="warning" />
                <div><h3>منطقة الإجراءات الحساسة</h3><p>إيقاف العضوية يخص هذا الفرع؛ تعطيل الحساب يؤثر في جميع الفروع.</p></div>
              </div>
              <div className="team-danger-actions">{danger.map(actionButton)}</div>
            </section>
          )}
          {error && <Notice kind="error">{error}</Notice>}
        </div>
      ) : (
        action && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void send(action, new FormData(e.currentTarget));
            }}
          >
            <div className="team-dialog-body team-form-body">
              {member && (
                <div className="team-form-subject">
                  <Icon name="user" />
                  <div>
                    <strong>{member.displayName}</strong>
                    {context && <small>{context}</small>}
                  </div>
                </div>
              )}
              {member && action.fields?.some((f) => f.name === 'roleCode') && (
                <div className="team-current-roles">
                  <span className="team-field-caption">الأدوار الحالية</span>
                  <RoleChips codes={member.roleCodes} />
                </div>
              )}
              {action.note && <p className="team-action-note">{action.note}</p>}
              {action.fields && action.fields.length > 0 && (
                <div className="team-form-fields">
                  {action.fields.map((f) => (
                    <label key={f.name}>
                      <span>{f.label}</span>
                      {f.choices ? (
                        <select name={f.name} required={!f.optional} defaultValue="">
                          <option value="">{f.optional ? 'بدون دور' : 'اختر من القائمة'}</option>
                          {f.choices.map((o) => (
                            <option value={o.value} key={o.value}>
                              {o.label}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          name={f.name}
                          defaultValue={f.value}
                          required={!f.optional}
                          minLength={f.min}
                          maxLength={f.max}
                          type={f.type ?? 'text'}
                          autoComplete={f.type === 'password' ? 'new-password' : 'off'}
                        />
                      )}
                    </label>
                  ))}
                </div>
              )}
              {error && <Notice kind="error">{error}</Notice>}
            </div>
            <DialogActions>
              <Button
                type="submit"
                className={action.destructive ? 'negative' : ''}
                disabled={busy || locked}
              >
                {busy ? 'جارٍ التنفيذ…' : action.fields ? 'حفظ' : 'تأكيد'}
              </Button>
              <DialogCancel disabled={busy} initialFocus={action.destructive === true} />
            </DialogActions>
          </form>
        )
      )}
    </DialogFrame>
  );
}
function BranchCard({
  row,
  current,
  open,
}: {
  row: Branch;
  current: boolean;
  open: (action: Action) => void;
}) {
  return (
    <article className="team-branch">
      <div className="team-strip">
        <span className="team-symbol">
          <Icon name="branches" />
        </span>
        <div>
          <h2>{row.name}</h2>
          <small>
            <bdi>{row.code}</bdi>
            {current ? ' · فرعك الحالي' : ''}
          </small>
        </div>
        <span className={'team-tag ' + (!row.isActive ? 'off' : '')}>
          {row.isDefault ? 'افتراضي' : row.isActive ? 'مفعّل' : 'معطّل'}
        </span>
      </div>
      {([
        ['pin', row.addressText || 'العنوان غير محدد'],
        ['user', row.phone || 'لا يوجد هاتف'],
        ['calendar', row.hoursText || 'ساعات العمل غير محددة'],
        ['staff', 'الأعضاء النشطون: ' + row.memberCount],
      ] as [string, string][]).map(([icon, v]) => (
        <div className="team-line" key={icon}>
          <Icon name={icon} />
          <bdi>{v}</bdi>
        </div>
      ))}
      <div className="team-buttons">
        <Button icon="edit" className="quiet" onClick={() => open(branchEditor(row))}>
          تعديل
        </Button>
        {!row.isDefault && (
          <>
            {row.isActive && (
              <button onClick={() => open(branchChange(row, true))}>تعيين كافتراضي</button>
            )}
            <button className={row.isActive ? 'ui-button negative' : ''} onClick={() => open(branchChange(row))}>
              {row.isActive ? 'تعطيل' : 'تفعيل'}
            </button>
          </>
        )}
      </div>
    </article>
  );
}
export function Team({
  mode,
  workspace,
  refresh,
  sync = refresh,
}: {
  mode: 'branches' | 'staff';
  workspace: Workspace;
  refresh: () => void;
  /** Updates the shell (branch names, permissions) without rebuilding this page. */
  sync?: () => void;
}) {
  const staff = mode === 'staff';
  const branchId = workspace.activeBranchId ?? '';
  const context = staff
    ? (workspace.branches.find((b) => b.id === branchId)?.name ?? '')
    : 'جميع الفروع';
  const title = staff ? 'الموظفون والصلاحيات' : 'إدارة الفروع';
  const [sites, setSites] = useState<Branch[]>(),
    [team, setTeam] = useState<TeamData>(),
    [matrix, setMatrix] = useState<MatrixData>(),
    [matrixOpen, openMatrix] = useState(
      () => staff && location.hash === '#permissions',
    ),
    [matrixRole, setMatrixRole] = useState<string>();
  const deepLinked = useRef(false);
  useEffect(() => {
    if (!staff) return;
    const followHash = () => {
      if (location.hash !== '#permissions') deepLinked.current = false;
      else if (matrix && !deepLinked.current) {
        deepLinked.current = true;
        openMatrix(true);
      }
    };
    followHash();
    window.addEventListener('hashchange', followHash);
    return () => window.removeEventListener('hashchange', followHash);
  }, [matrix, staff]);
  const [error, fail] = useState(''),
    [notice, say] = useState(''),
    [matrixError, setMatrixError] = useState(''),
    [version, reload] = useState(0),
    [editor, edit] = useState<Editor>();
  const [query, search] = useState(''),
    [filter, status] = useState(''),
    [role, pick] = useState(''),
    [page, go] = useState(1);
  useEffect(() => {
    document.title = pageTitleForPath(location.pathname);
    let live = true;
    async function load() {
      if (!staff) {
        const result = await readBranches();
        if (live) setSites(result);
        return;
      }
      const data = await readStaff(branchId);
      if (!live) return;
      setTeam(data);
      if (data.access.matrix) {
        try {
          const result = await readMatrix(branchId);
          if (live) setMatrix(result);
        } catch (e) {
          if (live) setMatrixError(message(e));
        }
      }
    }
    load().catch((e) => {
      if (live) fail(message(e));
    });
    return () => {
      live = false;
    };
  }, [branchId, staff, title, version]);
  function saved() {
    if (staff && editor?.member?.userId === team?.access.actor) {
      refresh();
      return;
    }
    edit(undefined);
    say('تم حفظ التغيير.');
    if (!staff) {
      sync();
      reload((n) => n + 1);
      return;
    }
    setTeam(undefined);
    setMatrix(undefined);
    setMatrixError('');
    go(1);
    reload((n) => n + 1);
  }
  const open = (action: Action) => edit({ action });
  const members = team?.staff ?? [],
    branches = sites ?? [];
  const active = staff ? members.filter(enabled).length : branches.filter((b) => b.isActive).length;
  const total = staff ? members.length : branches.length;
  const match = (on: boolean, ...fields: (string | null)[]) =>
    (!filter || on === (filter === 'active')) &&
    fields.some((f) => f?.toLowerCase().includes(query.trim().toLowerCase()));
  const shown = members.filter(
    (m) => (!role || m.roleCodes.includes(role)) && match(enabled(m), m.displayName, m.phone, m.email),
  );
  const filtered = branches.filter((b) =>
    match(b.isActive, b.name, b.code, b.addressText, b.phone, b.hoursText),
  );
  const count = staff ? shown.length : filtered.length;
  const roles = staffRoleFilterOptions(
    Array.from(
      new Set([...(matrix?.roles.map((r) => r.code) ?? []), ...members.flatMap((m) => m.roleCodes)]),
    ),
  );
  const roleCounts = roles.map((code) => ({ code, count: members.filter((m) => m.roleCodes.includes(code)).length }))
    .sort((a, b) => {
      const ai = roleOrder.indexOf(a.code), bi = roleOrder.indexOf(b.code);
      return (ai < 0 ? roleOrder.length : ai) - (bi < 0 ? roleOrder.length : bi) || a.code.localeCompare(b.code);
    });
  const withoutRole = members.filter((m) => !m.roleCodes.length).length;
  const choices = [
    { value: '', label: staff ? 'إجمالي الموظفين' : 'كل الفروع' },
    { value: 'active', label: staff ? 'النشطون' : 'نشط' },
    { value: 'inactive', label: staff ? 'غير النشطين' : 'غير نشط' },
  ];
  const statusChoices = [
    { value: '', label: 'كل الحالات' },
    { value: 'active', label: 'نشط' },
    { value: 'inactive', label: 'غير نشط' },
  ];
  const ready = staff ? !!team : !!sites;
  function chooseStatus(value: string) { status(value); go(1); }
  function chooseRole(value: string) { pick(value); go(1); }
  return (
    <div className={'team-page' + (staff ? ' team-staff' : '')}>
      <div className="team-head">
        <div>
          <h1>{title}</h1>
          <small>
            <Icon name={staff ? 'pin' : 'branches'} />
            {context}
          </small>
        </div>
        <div className="team-buttons">
          {workspace.permissions?.includes('audit.read') && (
            <a className="ui-button quiet team-audit-link" href="/app/audit#sensitive">
              <Icon name="audit" />
              سجل التدقيق
            </a>
          )}
          <Button className="quiet refresh-control" icon="refresh" aria-label="تحديث البيانات" onClick={refresh} />
          {ready && staff && matrix && (
            <Button
              icon="lock"
              className="quiet"
              onClick={() => {
                setMatrixRole(undefined);
                openMatrix(true);
              }}
            >
              ضبط الصلاحيات
            </Button>
          )}
          {ready && (!staff || team?.access.manage) && (
            <Button icon="plus" onClick={() => open(team ? profile(team, matrix) : branchEditor())}>
              {staff ? 'إضافة موظف' : 'إضافة فرع'}
            </Button>
          )}
        </div>
      </div>
      {notice && <Notice kind="success">{notice}</Notice>}
      {matrixError && <Notice kind="error">تعذّر تحميل الصلاحيات. {matrixError}</Notice>}
      {error ? (
        <Notice kind="error">{error}</Notice>
      ) : !ready ? (
        <Notice kind="loading">جارٍ تحميل البيانات…</Notice>
      ) : (
        <>
          <div className="team-overview">
            <div className="team-stats">
              {choices.map(({ value, label }, i) => (
                <button
                  key={value}
                  aria-pressed={filter === value}
                  onClick={() => chooseStatus(value)}
                >
                  <span className="team-symbol">
                    <Icon name={i === 0 ? (staff ? 'staff' : 'branches') : i === 1 ? 'check' : 'pause'} />
                  </span>
                  <div>{label}<strong>{[total, active, total - active][i]}</strong></div>
                </button>
              ))}
            </div>
            {staff && (roleCounts.length > 0 || withoutRole > 0) && (
              <section className="team-role-distribution" aria-label="توزيع الأدوار">
                <div><Icon name="staff" /><strong>توزيع الأدوار</strong></div>
                <div className="team-distribution-chips">
                  {roleCounts.map(({ code, count }) => {
                    const visual = roleVisual(code);
                    return (
                      <button key={code} type="button" className={'team-distribution-chip team-tone-' + visual.tone}
                        aria-pressed={role === code} onClick={() => chooseRole(role === code ? '' : code)}>
                        <Icon name={visual.icon} /><span>{roleName(code)}</span><b>{count}</b>
                      </button>
                    );
                  })}
                  {withoutRole > 0 && <span className="team-distribution-chip team-without-role"><Icon name="user" />بدون دور<b>{withoutRole}</b></span>}
                </div>
              </section>
            )}
          </div>
          <section className="panel team-directory">
            <div className={'team-tools' + (staff ? ' team-staff-tools' : '')}>
              <SearchField
                label="بحث"
                placeholder={
                  staff
                    ? 'الاسم أو الهاتف أو البريد الإلكتروني'
                    : 'اسم الفرع أو الرمز أو العنوان أو الهاتف'
                }
                value={query}
                onChange={(v) => {
                  search(v);
                  go(1);
                }}
              />
              {staff ? (
                <>
                  <div className="team-status-tabs" role="group" aria-label="تصفية حسب الحالة">
                    {[['', 'الكل', total], ['active', 'نشط', active], ['inactive', 'غير نشط', total - active]].map(([value, label, amount]) => (
                      <button key={value} type="button" aria-pressed={filter === value} onClick={() => chooseStatus(String(value))}>
                        {label}<span>{amount}</span>
                      </button>
                    ))}
                  </div>
                  <div className="team-role-select">
                    <Icon name="lock" />
                    <SelectField label="الدور" options={[{ value: '', label: 'كل الأدوار' }, ...roles.map((code) => ({ value: code, label: roleName(code) }))]}
                      value={role} onChange={chooseRole} />
                  </div>
                  <SelectField label="الحالة" value={filter} options={statusChoices} onChange={chooseStatus} />
                </>
              ) : (
                <SelectField label="الحالة" value={filter} options={statusChoices} onChange={chooseStatus} />
              )}
            </div>
            {team ? (
              <DataTable
                label="فريق الفرع"
                rowKey={(m) => m.userId}
                rows={shown.slice((page - 1) * 12, page * 12)}
                empty="لا يوجد موظفون مطابقون."
                columns={[
                  {
                    label: 'الموظف',
                    cell: (m) => (
                      <div className="team-person">
                        <span className="team-symbol" aria-hidden="true">{m.displayName[0] || <Icon name="user" />}</span>
                        <div>
                          <div className="team-person-name">
                            <strong>{m.displayName}</strong>
                            {m.userId === team.access.actor && <span className="team-self">أنت</span>}
                          </div>
                          <small className="team-person-contact">
                            {m.phone && <bdi dir="ltr">{m.phone}</bdi>}
                            {m.email && <bdi dir="ltr">{m.email}</bdi>}
                            {!m.phone && !m.email && <span>لا توجد بيانات تواصل</span>}
                          </small>
                        </div>
                      </div>
                    ),
                  },
                  {
                    label: 'الأدوار',
                    cell: (m) => <RoleChips codes={m.roleCodes} />,
                  },
                  {
                    label: 'الحساب',
                    cell: (m) => <Status active={m.accountActive} account />,
                  },
                  {
                    label: 'عضوية الفرع',
                    cell: (m) => <Status active={m.memberActive} />,
                  },
                  {
                    label: 'الإجراءات',
                    cell: (m) => (
                      <div className="team-row-actions">
                        <Button className="quiet team-detail-trigger" icon="eye" onClick={() => edit({ member: m })}>
                          التفاصيل
                        </Button>
                        {matrix && m.roleCodes.length > 0 && (
                          <Button className="quiet team-row-permissions" icon="lock"
                            aria-label={m.roleCodes.length === 1 ? 'عرض صلاحيات الدور لـ ' + m.displayName : 'عرض أدوار ' + m.displayName}
                            title={m.roleCodes.length === 1 ? 'عرض صلاحيات ' + roleName(m.roleCodes[0]!) : 'عرض أدوار الموظف'}
                            onClick={() => {
                              if (m.roleCodes.length === 1) { setMatrixRole(m.roleCodes[0]); openMatrix(true); }
                              else edit({ member: m });
                            }}>
                            {m.roleCodes.length === 1 ? 'الصلاحيات' : 'الأدوار'}
                          </Button>
                        )}
                      </div>
                    ),
                  },
                ]}
              />
            ) : count ? (
              <div className="team-grid">
                {filtered.slice((page - 1) * 12, page * 12).map((row) => (
                  <BranchCard row={row} key={row.id} current={row.id === branchId} open={open} />
                ))}
              </div>
            ) : (
              <Notice kind="empty">لا توجد فروع مطابقة.</Notice>
            )}
            <Pagination page={page} pages={Math.ceil(count / 12)} onChange={go} />
          </section>
        </>
      )}
      {editor && (
        <TeamDialog
          editor={editor}
          context={context}
          staff={staff}
          close={() => edit(undefined)}
          saved={saved}
          actions={team && editor.member ? memberActions(team, editor.member, matrix) : []}
          viewPermissions={
            matrix
              ? (roleCode) => {
                  edit(undefined);
                  setMatrixRole(roleCode);
                  openMatrix(true);
                }
              : undefined
          }
        />
      )}
      {matrixOpen && matrix && (
        <MatrixDialog
          data={matrix}
          initialRoleCode={matrixRole}
          onClose={() => {
            openMatrix(false);
            setMatrixRole(undefined);
          }}
          onSaved={() => {
            openMatrix(false);
            setMatrixRole(undefined);
            say('تم حفظ الصلاحيات وتسجيلها في سجل الرقابة.');
            sync();
            reload((n) => n + 1);
          }}
        />
      )}
    </div>
  );
}
