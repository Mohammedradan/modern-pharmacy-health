import { permissionNames } from './permissions';
import { useState } from 'react';
import { Button, SearchField, SelectField, Notice } from '../ui/controls';
import { roleName, write, enc, type MatrixData, type Action } from './model';
export function Matrix({ data, open }: { data: MatrixData; open: (action: Action) => void }) {
  const [code, role] = useState(
    data.roles.find((r) => r.code === 'pharmacist')?.code ?? data.roles[0]?.code ?? '',
  );
  const [query, search] = useState('');
  const [scope, filter] = useState('');
  const [draft, set] = useState<string[]>();
  const before = data.grants[code] ?? [];
  const selected = draft ?? before;
  const add = selected.filter((v) => !before.includes(v)),
    remove = before.filter((v) => !selected.includes(v));
  const changed = add.length + remove.length;
  const editable = data.canManage && code !== 'owner' && !!data.grants[code];
  const rows = data.permissions.filter(
    (p) =>
      (!scope || scope === p.scope) &&
      [p.code, p.description, permissionNames[p.code] ?? ''].some((v) =>
        v.toLowerCase().includes(query.trim().toLowerCase()),
      ),
  );
  function review() {
    open({
      title: 'مراجعة صلاحيات ' + roleName(code),
      note: [
        'التغيير يشمل الدور في جميع الفروع.',
        ...add.map((c) => 'منح: ' + (permissionNames[c] ?? c)),
        ...remove.map((c) => 'سحب: ' + (permissionNames[c] ?? c)),
      ].join('\n'),
      async send() {
        await write('/admin/roles-matrix/' + enc(code), 'PATCH', {
          expectedPermissionCodes: before,
          permissionCodes: selected,
        });
      },
    });
  }
  return (
    <section className="panel team-matrix">
      <div className="team-tools">
        <SelectField
          label="اختر الدور"
          value={code}
          options={data.roles.map((r) => ({ value: r.code, label: roleName(r.code) }))}
          onChange={(next) => {
            if (!changed || confirm('تجاهل تعديلات الدور غير المحفوظة؟')) {
              set(undefined);
              role(next);
            }
          }}
        />
        <SearchField label="بحث في الصلاحيات" value={query} onChange={search} />
        <SelectField
          label="نطاق الصلاحية"
          value={scope}
          onChange={filter}
          options={[
            { value: '', label: 'كل النطاقات' },
            { value: 'branch', label: 'على مستوى الفرع' },
            { value: 'global', label: 'على مستوى النظام' },
          ]}
        />
      </div>
      <div className="team-strip">
        <div>
          <strong>
            {roleName(code)} · {selected.length} من {data.permissions.length}
          </strong>
          <small>
            {code === 'owner'
              ? 'صلاحيات المالك محمية'
              : editable
                ? 'تعديل الدور يسري على جميع الفروع.'
                : 'للقراءة فقط'}
          </small>
        </div>
        {editable && (
          <>
            <Button disabled={!changed} className="quiet" onClick={() => set(undefined)}>
              تراجع
            </Button>
            <Button disabled={!changed} onClick={review}>
              مراجعة التغييرات ({changed})
            </Button>
          </>
        )}
      </div>
      {!rows.length && <Notice kind="empty">لا توجد صلاحيات مطابقة.</Notice>}
      <div className="team-permissions">
        {rows.map((p) => (
          <label key={p.code}>
            <input
              type="checkbox"
              aria-label={permissionNames[p.code] ?? p.code}
              disabled={!editable}
              checked={selected.includes(p.code)}
              onChange={(e) =>
                set(e.target.checked ? [...selected, p.code] : selected.filter((v) => v !== p.code))
              }
            />
            <div>
              <span>{permissionNames[p.code] ?? p.description}</span>
              <small>
                <bdi>{p.code}</bdi>
              </small>
            </div>
            <small>{p.scope === 'global' ? 'النظام' : 'الفرع'}</small>
          </label>
        ))}
      </div>
    </section>
  );
}
