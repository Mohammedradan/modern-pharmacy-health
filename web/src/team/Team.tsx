import { useEffect, useRef, useState } from 'react';
import { Button, Icon, Notice, SearchField, SelectField } from '../ui/controls';
import { DataTable, Pagination } from '../ui/data';
import type { Workspace } from '../dashboard';
import { PlatformApiError } from '../../../server/public/platform-api.js';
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
  type Action,
  type Branch,
  type Member,
  type MatrixData,
  type TeamData,
} from './model';
import { Matrix } from './Matrix';
import './team.css';
type Editor = { action?: Action; member?: Member };
function TeamDialog({
  editor,
  context,
  actions,
  close,
  saved,
}: {
  editor: Editor;
  context: string;
  actions: Action[];
  close: () => void;
  saved: () => void;
}) {
  const { member } = editor;
  const [action, choose] = useState(editor.action);
  const ref = useRef<HTMLDialogElement>(null);
  const [busy, wait] = useState(false),
    [error, fail] = useState(''),
    [locked, lock] = useState(false);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      className="ui-dialog team-dialog"
      aria-labelledby="team-title"
      onClose={close}
      onCancel={(e) => {
        if (busy) e.preventDefault();
      }}
    >
      <div className="ui-title">
        <h2 id="team-title">
          <Icon name={member ? 'user' : 'clipboard'} />
          {action?.title ?? member?.displayName}
        </h2>
        <Button disabled={busy} icon="close" aria-label="إغلاق" onClick={() => ref.current?.close()} />
      </div>
      <small>
        {context}
        {action && member ? ' · ' + member.displayName : ''}
      </small>
      {!action && member ? (
        <>
          <dl>
            {[
              ['الهاتف', member.phone],
              ['البريد', member.email],
              ['تاريخ العضوية', new Date(member.assignedAt).toLocaleDateString('ar-YE')],
              ['حالة الحساب', member.accountActive ? 'نشط' : 'معطّل'],
              ['عضوية الفرع', member.memberActive ? 'نشطة' : 'موقوفة'],
              ['أدوار الفرع', member.roleCodes.map(roleName).join('، ')],
            ].map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>
                  <bdi>{value || '—'}</bdi>
                </dd>
              </div>
            ))}
          </dl>
          <div className="team-choices">
            {actions.map((a) => (
              <Button className="quiet" key={a.title} onClick={() => choose(a)}>
                {a.title}
              </Button>
            ))}
          </div>
        </>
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
                  e instanceof PlatformApiError &&
                    (!e.status || e.status >= 500 || e.code === 'ROLE_CHANGED'),
                );
              }
            }}
          >
            {action.note && <p>{action.note}</p>}
            {action.fields?.map((f) => (
              <label key={f.name}>
                {f.label}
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
            {error && <Notice kind="error">{error}</Notice>}
            <div className="ui-actions">
              <Button className="quiet" disabled={busy} onClick={() => ref.current?.close()}>
                إلغاء
              </Button>
              <Button type="submit" disabled={busy || locked}>
                {busy ? 'جارٍ التنفيذ…' : action.fields ? 'حفظ' : 'تأكيد'}
              </Button>
            </div>
          </form>
        )
      )}
    </dialog>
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
      {[
        ['pin', row.addressText || 'العنوان غير محدد'],
        ['user', row.phone || 'لا يوجد هاتف'],
        ['calendar', row.hoursText || 'ساعات العمل غير محددة'],
        ['staff', 'الأعضاء النشطون: ' + row.memberCount],
      ].map(([icon, v]) => (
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
            <button className={row.isActive ? 'danger' : ''} onClick={() => open(branchChange(row))}>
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
}: {
  mode: 'branches' | 'staff';
  workspace: Workspace;
  refresh: () => void;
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
    [permissions, tab] = useState(
      staff && location.hash === '#permissions' && workspace.permissions?.includes('roles.read') === true,
    );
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
    document.title = title + ' | الصيدلية الحديثة';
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
    if (!staff || permissions || editor?.member?.userId === team?.access.actor) {
      refresh();
      return;
    }
    edit(undefined);
    say('تم حفظ التغيير.');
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
  const roles = Array.from(
    new Set([...(matrix?.roles.map((r) => r.code) ?? []), ...members.flatMap((m) => m.roleCodes)]),
  );
  const choices = [
    { value: '', label: staff ? 'كل الموظفين' : 'كل الفروع' },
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
          <Button className="quiet" icon="refresh" aria-label="تحديث البيانات" onClick={refresh} />
          {ready && !permissions && (!staff || team?.access.manage) && (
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
          {staff && matrix && (
            <div className="team-tabs">
              <button aria-pressed={!permissions} onClick={() => tab(false)}>
                <Icon name="staff" />
                فريق الفرع
              </button>
              <button
                aria-pressed={permissions}
                onClick={() => {
                  say('');
                  tab(true);
                }}
              >
                <Icon name="lock" />
                مصفوفة الصلاحيات
              </button>
            </div>
          )}
          {permissions && matrix ? (
            <Matrix data={matrix} open={open} />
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
                    options={choices}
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
                        cell: (m) => m.roleCodes.map(roleName).join('، ') || 'بدون دور',
                      },
                      {
                        label: 'الحساب',
                        cell: (m) => (
                          <span className={'team-tag ' + (m.accountActive ? '' : 'off')}>
                            {m.accountActive ? 'نشط' : 'معطّل'}
                          </span>
                        ),
                      },
                      { label: 'عضوية الفرع', cell: (m) => (m.memberActive ? 'نشطة' : 'موقوفة') },
                      {
                        label: 'الإجراءات',
                        cell: (m) => (
                          <Button className="quiet" onClick={() => edit({ member: m })}>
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
        </>
      )}
      <footer>
        <a href={'/' + mode + '-admin.html'}>العودة إلى الشاشة الأصلية</a> ·{' '}
        <a href="/app/dashboard">لوحة الإدارة</a>
      </footer>
      {editor && (
        <TeamDialog
          editor={editor}
          context={permissions ? 'جميع الفروع' : context}
          close={() => edit(undefined)}
          saved={saved}
          actions={team && editor.member ? memberActions(team, editor.member, matrix) : []}
        />
      )}
    </div>
  );
}
