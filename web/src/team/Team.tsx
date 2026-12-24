import { useEffect, useRef, useState } from 'react';
import { Button, Icon, Notice, SearchField, SelectField } from '../ui/controls';
import { DialogActions, DialogCancel, DialogFrame } from '../ui/dialog';
import { useUnsavedGuard } from '../ui/unsaved';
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
  staffRoleFilterOptions,
  type Action,
  type Branch,
  type Member,
  type MatrixData,
  type TeamData,
} from './model';
import { MatrixDialog } from './Matrix';
import './team.css';
type Editor = { action?: Action; member?: Member };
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
      {codes.map((code) =>
        onPick ? (
          <button
            type="button"
            className="team-role-chip is-action"
            key={code}
            title={'عرض صلاحيات ' + roleName(code)}
            aria-label={'عرض صلاحيات ' + roleName(code)}
            onClick={() => onPick(code)}
          >
            <span>{roleName(code)}</span>
            <Icon name="lock" />
          </button>
        ) : (
          <span className="team-role-chip" key={code}>
            {roleName(code)}
          </span>
        ),
      )}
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
}: {
  editor: Editor;
  context: string;
  actions: Action[];
  close: () => void;
  saved: () => void;
  viewPermissions?: ((roleCode: string) => void) | undefined;
}) {
  const { member } = editor;
  const [action, choose] = useState(editor.action);
  const guard = useUnsavedGuard();
  const [busy, wait] = useState(false),
    [error, fail] = useState(''),
    [locked, lock] = useState(false);
  return (
    <DialogFrame
      className="team-dialog"
      title={action?.title ?? member?.displayName}
      icon={member ? 'user' : 'clipboard'}
      busy={busy}
      dismissible={!action}
      guard={guard}
      scrollKey={action}
      onClose={close}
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
            <div>
              <dt>الفرع</dt>
              <dd>{context || '—'}</dd>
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
            <div>
              <dt>حالة الحساب</dt>
              <dd>
                <span className={'team-status' + (member.accountActive ? '' : ' off')}>
                  {member.accountActive ? 'نشط' : 'معطّل'}
                </span>
              </dd>
            </div>
            <div>
              <dt>عضوية الفرع</dt>
              <dd>
                <span className={'team-status' + (member.memberActive ? '' : ' off')}>
                  {member.memberActive ? 'نشطة' : 'موقوفة'}
                </span>
              </dd>
            </div>
          </dl>
          <section className="team-detail-roles" aria-label="أدوار الفرع">
            <div className="team-detail-roles-head">
              <h3>أدوار الفرع</h3>
              <span className="team-role-count">{member.roleCodes.length}</span>
            </div>
            <RoleChips codes={member.roleCodes} onPick={viewPermissions} />
            {viewPermissions && member.roleCodes.length > 0 && (
              <small className="team-roles-hint">اضغط على الدور لعرض صلاحياته</small>
            )}
          </section>
          {actions.length > 0 && (
            <div className="team-choices">
              {actions.map((a) => (
                <Button className="quiet" key={a.title} onClick={() => choose(a)}>
                  {a.title}
                </Button>
              ))}
            </div>
          )}
        </div>
      ) : (
        action && (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (busy || locked) return;
              wait(true);
              fail('');
              try {
                await action.send(new FormData(e.currentTarget));
                saved();
              } catch (e) {
                wait(false);
                fail(message(e));
                lock(
                  isApiError(e) &&
                    (!e.status || e.status >= 500 || e.code === 'ROLE_CHANGED'),
                );
              }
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
    if (!deepLinked.current && matrix && location.hash === '#permissions') {
      deepLinked.current = true;
      openMatrix(true);
    }
  }, [matrix]);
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
  const choices = [
    { value: '', label: staff ? 'كل الموظفين' : 'كل الفروع' },
    { value: 'active', label: 'نشط' },
    { value: 'inactive', label: 'غير نشط' },
  ];
  const statusChoices = [
    { value: '', label: 'كل الحالات' },
    { value: 'active', label: 'نشط' },
    { value: 'inactive', label: 'غير نشط' },
  ];
  const ready = staff ? !!team : !!sites;
  return (
    <div className="team-page">
      <div className="team-head">
        <div>
          <h1>{title}</h1>
          <small>
            <Icon name={staff ? 'pin' : 'branches'} />
            {context}
          </small>
        </div>
        <div className="team-buttons">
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
          <div className="team-stats">
            {choices.map(({ value, label }, i) => (
              <button
                key={value}
                aria-pressed={filter === value}
                onClick={() => {
                  status(value);
                  go(1);
                }}
              >
                <span className="team-symbol">
                  <Icon
                    name={i === 0 ? (staff ? 'staff' : 'branches') : i === 1 ? 'check' : 'pause'}
                  />
                </span>
                <div>
                  {label}
                  <strong>{[total, active, total - active][i]}</strong>
                </div>
              </button>
            ))}
          </div>
          <section className="panel">
            <div className="team-tools">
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
              {staff && (
                <SelectField
                  label="الدور"
                  options={[
                    { value: '', label: 'كل الأدوار' },
                    ...roles.map((code) => ({ value: code, label: roleName(code) })),
                  ]}
                  value={role}
                  onChange={(v) => {
                    pick(v);
                    go(1);
                  }}
                />
              )}
              <SelectField
                label="الحالة"
                value={filter}
                options={statusChoices}
                onChange={(v) => {
                  status(v);
                  go(1);
                }}
              />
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
                        <span className="team-symbol">{m.displayName[0]}</span>
                        <div>
                          {m.displayName}
                          {m.userId === team.access.actor && ' (أنت)'}
                          <small>
                            <bdi dir="ltr">{m.phone || m.email}</bdi>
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
                    cell: (m) => (
                      <span className={'team-status' + (m.accountActive ? '' : ' off')}>
                        {m.accountActive ? 'نشط' : 'معطّل'}
                      </span>
                    ),
                  },
                  {
                    label: 'عضوية الفرع',
                    cell: (m) => (
                      <span className={'team-status' + (m.memberActive ? '' : ' off')}>
                        {m.memberActive ? 'نشطة' : 'موقوفة'}
                      </span>
                    ),
                  },
                  {
                    label: 'الإجراءات',
                    cell: (m) => (
                      <Button
                        className="quiet team-detail-trigger"
                        icon="eye"
                        onClick={() => edit({ member: m })}
                      >
                        التفاصيل
                      </Button>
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
