import { useState, useMemo, useEffect } from 'react';
import { DialogActions, DialogCancel, DialogFrame } from '../ui/dialog';
import { confirmDiscard, useUnsavedChanges } from '../ui/unsaved';
import type { Workspace } from '../dashboard';
import { Button, Notice, Icon } from '../ui/controls';
import {
  available,
  display,
  connect,
  problem,
  modes,
  orderApprovalPolicies,
  readPatch,
  type Values,
  type Service,
  type Section,
  type Config,
} from './model';
import { Audit } from './Audit';
import './settings.css';
import { formatNumber } from '../lib/formatters';
import { pageTitleForPath } from '../lib/page-titles';

export default function Settings({ workspace, mode }: { workspace: Workspace; mode: 'audit' | 'settings' }) {
  const service = useMemo(() => connect(workspace), [workspace]);
  const branch = workspace.branches.find((b) => b.id === workspace.activeBranchId)?.name ?? '';
  const audit = mode === 'audit',
    title = audit ? 'سجل الرقابة' : 'إعدادات النظام';
  const pages = workspace.pages.map((p) => p.path);
  useEffect(() => {
    document.title = pageTitleForPath(location.pathname);
  }, [title]);
  return (
    <div className="prefs">
      <div className="pref-header">
        <div>
          <small>الفرع النشط · {branch}</small>
          <h1>{title}</h1>
        </div>
        {pages.includes('/app/branches') && (
          <a href="/app/branches">
            <Icon name="branches" />
            الفروع
          </a>
        )}
        {pages.includes('/app/staff') && workspace.permissions?.includes('roles.read') && (
          <a href="/app/staff#permissions">
            <Icon name="lock" />
            الأدوار والصلاحيات
          </a>
        )}
        {audit
          ? pages.includes('/app/settings') && (
              <a href="/app/settings">
                <Icon name="settings" />
                الإعدادات
              </a>
            )
          : pages.includes('/app/audit') && (
              <a href="/app/audit">
                <Icon name="audit" />
                سجل الرقابة
              </a>
            )}
      </div>
      {audit ? (
        <Audit service={service} />
      ) : (
        <Editor service={service} branch={branch} permissions={workspace.permissions ?? []} />
      )}
    </div>
  );
}
function Editor({
  service,
  permissions,
  branch,
}: {
  service: Service;
  permissions: string[];
  branch: string;
}) {
  const tabs = available(permissions);
  const [tab, choose] = useState(tabs[0]),
    [version, bump] = useState(0),
    [dirty, edit] = useState(false),
    [busy, wait] = useState(false),
    [error, fail] = useState(''),
    [notice, say] = useState('');
  const [config, set] = useState<Config>(),
    [before, load] = useState<Values>(),
    [patch, review] = useState<Values>();
  useUnsavedChanges(dirty);
  useEffect(() => {
    let live = true;
    async function read() {
      const config = await service.load();
      const values = tab.scope === 'global' ? config.settings : await service.extra(tab.scope);
      if (live) {
        set(config);
        load(values);
      }
    }
    read().catch((e) => {
      if (live) fail(problem(e));
    });
    return () => {
      live = false;
    };
  }, [tab, version, service]);
  async function move(next: Section) {
    if (dirty && !(await confirmDiscard())) return;
    edit(false);
    load(undefined);
    set(undefined);
    review(undefined);
    fail('');
    say('');
    choose(next);
    bump((v) => v + 1);
  }
  async function save() {
    if (!before || !patch || busy) return;
    wait(true);
    try {
      const saved = await service.save(tab.scope, before, patch);
      load(saved);
      edit(false);
      say('حُفظت التغييرات وسُجّلت في سجل الرقابة.');
      review(undefined);
    } catch (e) {
      fail(problem(e));
    } finally {
      wait(false);
    }
  }
  const scope = tab.scope === 'store' ? branch : 'جميع الفروع';
  return (
    <div className="pref-grid">
      <div className="pref-tabs" aria-label="أقسام الإعدادات">
        {tabs.map((s) => (
          <button
            key={s.name}
            type="button"
            disabled={busy}
            aria-pressed={s === tab}
            onClick={() => s !== tab && move(s)}
          >
            <Icon name={s.icon} />
            {s.name}
          </button>
        ))}
      </div>
      <div className="pref-card">
        <div className="pref-top">
          <h2>{tab.name}</h2>
          <span>{scope}</span>
          <Button className="quiet refresh-control" icon="refresh" disabled={busy} onClick={() => move(tab)}>
            تحديث البيانات
          </Button>
        </div>
        <p>{tab.hint}</p>
        {error && !patch && <Notice kind="error">{error}</Notice>}
        {notice && <Notice kind="success">{notice}</Notice>}
        {before && config ? (
          <form
            key={JSON.stringify(before)}
            autoComplete="off"
            onChange={() => {
              edit(true);
              say('');
              fail('');
            }}
            onSubmit={(e) => {
              e.preventDefault();
              say('');
              fail('');
              try {
                const changes = readPatch(tab, before, new FormData(e.currentTarget));
                if (!Object.keys(changes).length) {
                  edit(false);
                  say('لا توجد تغييرات للحفظ.');
                  return;
                }
                review(changes);
              } catch {
                fail(
                  tab.scope === 'store'
                    ? 'اختر طريقة استلام واحدة على الأقل وتحقق من رابط واتساب.'
                    : 'استخدم أعدادًا صحيحة ضمن الحدود الموضحة.',
                );
              }
            }}
          >
            <fieldset disabled={busy} className="pref-fields">
              {tab.fields.map((f) => {
                const v = before[f.key];
                if (f.key === 'orderApprovalPolicy') {
                  return (
                    <fieldset key={f.key} className="pref-radio-group" aria-label={f.label}>
                      <legend>{f.label}</legend>
                      {orderApprovalPolicies.map((option) => (
                        <label key={option.value} className="pref-radio-option">
                          <input
                            type="radio"
                            name={f.key}
                            value={option.value}
                            defaultChecked={v === option.value}
                          />
                          <span>
                            <strong>{option.label}</strong>
                            <small>{option.description}</small>
                          </span>
                        </label>
                      ))}
                    </fieldset>
                  );
                }
                return typeof v === 'boolean' ? (
                  <label key={f.key} className="pref-toggle">
                    <input type="checkbox" name={f.key} defaultChecked={v} />
                    {f.label}
                  </label>
                ) : (
                  <label key={f.key}>
                    {f.label}
                    {f.key === 'currencyCode' ? (
                      <select name={f.key} defaultValue={v}>
                        {config.currencies.map((c) => (
                          <option value={c.code} key={c.code}>
                            {c.name} · {c.code} ({c.scale} منازل عشرية)
                          </option>
                        ))}
                        {!config.currencies.some((c) => c.code === v) && (
                          <option value={v}>{v} · غير مفعّلة</option>
                        )}
                      </select>
                    ) : f.key === 'mode' ? (
                      <select name={f.key} defaultValue={v}>
                        {Object.entries(modes).map(([k, name]) => (
                          <option value={k} key={k}>
                            {name}
                          </option>
                        ))}
                      </select>
                    ) : f.key === 'announcement' ? (
                      <textarea name={f.key} defaultValue={v} maxLength={f.limit} rows={3} />
                    ) : (
                      <input
                        name={f.key}
                        defaultValue={v}
                        maxLength={f.limit ?? 16}
                        required={!!f.max}
                        dir={f.max ? 'ltr' : 'auto'}
                        inputMode={f.max ? 'numeric' : 'text'}
                      />
                    )}
                    {f.max && (
                      <small>
                        من {formatNumber(f.min ?? 0)} إلى {formatNumber(f.max)}
                      </small>
                    )}
                    {f.hint && <small>{f.hint}</small>}
                  </label>
                );
              })}
            </fieldset>
            <div className="pref-actions">
              <Button type="submit" disabled={busy} icon="check">
                مراجعة التغييرات
              </Button>
              <Button disabled={busy || !dirty} className="quiet" onClick={() => move(tab)}>
                تجاهل التعديلات
              </Button>
            </div>
          </form>
        ) : (
          !error && <Notice kind="loading">تحميل الإعدادات…</Notice>
        )}
        {before && patch && (
        <DialogFrame
          title={'تأكيد تعديل ' + tab.name}
          busy={busy}
          onClose={() => {
            review(undefined);
            fail('');
          }}
        >
          <p>نطاق التغيير: {scope}</p>
          {tab.fields
              .filter((f) => f.key in patch)
              .map((f) => (
                <div className="pref-change" key={f.key}>
                  <strong>{f.label}</strong>
                  <p>قبل: {display(f.key, before, config)}</p>
                  <p>بعد: {display(f.key, { ...before, ...patch }, config)}</p>
                </div>
              ))}
          {error && <Notice kind="error">{error}</Notice>}
          <DialogActions>
            <Button disabled={busy} onClick={save}>
              {busy ? 'جارٍ الحفظ…' : 'تأكيد الحفظ'}
            </Button>
            <DialogCancel disabled={busy} />
          </DialogActions>
        </DialogFrame>
        )}
      </div>
    </div>
  );
}
