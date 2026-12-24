import { useState, useMemo, useEffect, useRef } from 'react';
import { DialogActions, DialogCancel, DialogFrame } from '../ui/dialog';
import { confirmDiscard, useUnsavedChanges } from '../ui/unsaved';
import type { Workspace } from '../dashboard';
import { Button, Notice, Icon, SearchField } from '../ui/controls';
import {
  available,
  connect,
  display,
  modes,
  problem,
  readPatch,
  type Values,
  type Service,
  type Tab,
  type Config,
} from './model';
import { buildGroups, filterGroups, matchingFieldKeys, type NavGroup } from './workspace-nav';
import { OrderPlanPanel } from './OrderPlan';
import { Audit } from './Audit';
import './settings.css';
import { formatNumber } from '../lib/formatters';
import { pageTitleForPath } from '../lib/page-titles';

function Sidebar({
  groups,
  query,
  setQuery,
  activeKey,
  onSelect,
  branch,
  busy = false,
  tabsRef,
}: {
  groups: NavGroup[];
  query: string;
  setQuery: (value: string) => void;
  activeKey?: string;
  onSelect?: (name: string) => void;
  branch: string;
  busy?: boolean;
  tabsRef: React.RefObject<HTMLDivElement | null>;
}) {
  const visible = useMemo(() => filterGroups(groups, query), [groups, query]);
  const count = visible.reduce((total, group) => total + group.items.length, 0);
  return (
    <div className="pref-sidebar" role="complementary" aria-label="دليل الإعدادات">
      <small className="pref-branch-line">الفرع النشط · {branch}</small>
      <div className="pref-branch-card">
        <span className="pref-badge pref-tone-emerald">
          <Icon name="branches" />
        </span>
        <span className="pref-branch-meta">
          <strong>{branch || 'الفرع النشط'}</strong>
          <small>مساحة إعدادات النظام</small>
        </span>
      </div>
      <div className="pref-search">
        <SearchField
          label="بحث سريع داخل الإعدادات"
          placeholder="بحث سريع داخل الإعدادات…"
          value={query}
          onChange={setQuery}
        />
        {query.trim() && (
          <small className="pref-search-count" role="status">
            {count} نتيجة
          </small>
        )}
      </div>
      <div className="pref-nav" ref={tabsRef} aria-label="أقسام الإعدادات">
        {visible.map((group) => (
          <section className="pref-nav-group" key={group.id}>
            <h2 className="pref-nav-title">{group.title}</h2>
            <div className="pref-nav-links">
              {group.items.map((item) => {
                const badge = (
                  <span className={`pref-badge pref-tone-${item.tone}`}>
                    <Icon name={item.icon} />
                  </span>
                );
                const content = (
                  <>
                    <span className="pref-nav-name">{item.name}</span>
                    {item.external && (
                      <span className="pref-external">
                        <Icon name="arrow" />
                        <small>صفحة مستقلة</small>
                      </span>
                    )}
                  </>
                );
                if (item.href)
                  return (
                    <a className="pref-nav-item" href={item.href} key={item.key}>
                      {badge}
                      {content}
                    </a>
                  );
                if (item.active || !onSelect)
                  return (
                    <span className="pref-nav-item" aria-current="page" key={item.key}>
                      {badge}
                      {content}
                    </span>
                  );
                return (
                  <button
                    key={item.key}
                    type="button"
                    className="pref-nav-item"
                    disabled={busy}
                    aria-pressed={activeKey === item.name}
                    onClick={() => onSelect(item.name)}
                  >
                    {badge}
                    {content}
                  </button>
                );
              })}
            </div>
          </section>
        ))}
        {!visible.length && <p className="pref-nav-empty">لا توجد أقسام مطابقة للبحث.</p>}
      </div>
    </div>
  );
}

export default function Settings({ workspace, mode }: { workspace: Workspace; mode: 'audit' | 'settings' }) {
  const service = useMemo(() => connect(workspace), [workspace]);
  const branch = workspace.branches.find((b) => b.id === workspace.activeBranchId)?.name ?? '';
  const audit = mode === 'audit',
    title = audit ? 'سجل الرقابة' : 'إعدادات النظام';
  const pages = workspace.pages.map((p) => p.path);
  const permissions = workspace.permissions ?? [];
  const tabs = useMemo(() => (audit ? null : available(permissions)), [audit, permissions]);
  const groups = useMemo(
    () => buildGroups({ tabs: tabs ?? [], pages, permissions, audit }),
    [tabs, pages, permissions, audit],
  );
  const [query, setQuery] = useState('');
  const tabsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    document.title = pageTitleForPath(location.pathname);
  }, [title]);
  return (
    <div className="prefs">
      <div className="pref-header">
        <h1>{title}</h1>
      </div>
      {audit ? (
        <div className="pref-grid">
          <Sidebar
            groups={groups}
            query={query}
            setQuery={setQuery}
            branch={branch}
            tabsRef={tabsRef}
          />
          <div className="pref-content">
            <Audit service={service} />
          </div>
        </div>
      ) : (
        <Editor
          service={service}
          branch={branch}
          permissions={permissions}
          tabs={tabs!}
          groups={groups}
          query={query}
          setQuery={setQuery}
          tabsRef={tabsRef}
        />
      )}
    </div>
  );
}

function Editor({
  service,
  permissions,
  branch,
  tabs,
  groups,
  query,
  setQuery,
  tabsRef,
}: {
  service: Service;
  permissions: string[];
  branch: string;
  tabs: [Tab, ...Tab[]];
  groups: NavGroup[];
  query: string;
  setQuery: (value: string) => void;
  tabsRef: React.RefObject<HTMLDivElement | null>;
}) {
  const [tab, choose] = useState<Tab>(tabs[0]),
    [version, bump] = useState(0),
    [dirty, edit] = useState(false),
    [busy, wait] = useState(false),
    [error, fail] = useState(''),
    [notice, say] = useState('');
  const [config, set] = useState<Config>(),
    [before, load] = useState<Values>(),
    [patch, review] = useState<Values>();
  useUnsavedChanges(dirty);
  // Keep the active section visible in the horizontal scroller on small screens
  // by centering it; on wide screens the sidebar is not scrollable, so this is a no-op.
  useEffect(() => {
    const container = tabsRef.current;
    if (!container || container.scrollWidth <= container.clientWidth) return;
    const active = container.querySelector<HTMLButtonElement>('.pref-nav-item[aria-pressed="true"]');
    active?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
  }, [tab, tabsRef]);
  useEffect(() => {
    const current = tab;
    // The plan tab loads its own state through the plan endpoints.
    if (current.scope === 'plan') {
      set(undefined);
      load(undefined);
      review(undefined);
      return;
    }
    const scope = current.scope;
    let live = true;
    async function read() {
      const config = await service.load();
      const values = scope === 'global' ? config.settings : await service.extra(scope);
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
  async function move(next: Tab) {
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
  async function select(name: string) {
    const next = tabs.find((candidate) => candidate.name === name);
    if (next && next !== tab) await move(next);
  }
  async function save() {
    if (tab.scope === 'plan' || !before || !patch || busy) return;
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
  const sidebar = (
    <Sidebar
      groups={groups}
      query={query}
      setQuery={setQuery}
      activeKey={tab.name}
      onSelect={select}
      branch={branch}
      busy={busy}
      tabsRef={tabsRef}
    />
  );
  if (tab.scope === 'plan')
    return (
      <div className="pref-grid">
        {sidebar}
        <div className="pref-content">
          <OrderPlanPanel service={service} />
        </div>
      </div>
    );
  const matched = matchingFieldKeys(tab.fields, query);
  return (
    <div className="pref-grid">
      {sidebar}
      <div className="pref-content">
        <div className="pref-card">
          <div className="pref-section-head">
            <span className={`pref-badge pref-badge-lg pref-tone-${tab.name === 'هوية الصيدلية' ? 'emerald' : tab.name === 'متجر الفرع' ? 'success' : tab.name === 'وضع التشغيل' ? 'rose' : tab.name === 'تنبيهات المخزون' ? 'amber' : 'blue'}`}>
              <Icon name={tab.icon} />
            </span>
            <div className="pref-section-title">
              <h2>{tab.name}</h2>
              <p>{tab.hint}</p>
            </div>
            <span className="pref-scope-chip">{scope}</span>
            <Button className="quiet refresh-control" icon="refresh" disabled={busy} onClick={() => move(tab)}>
              تحديث البيانات
            </Button>
          </div>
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
                  const className = `pref-field${matched.has(f.key) ? ' is-match' : ''}`;
                  return typeof v === 'boolean' ? (
                    <label key={f.key} className={`pref-toggle ${className}`}>
                      <input type="checkbox" role="switch" name={f.key} defaultChecked={v} />
                      <span className="pref-toggle-text">
                        <strong>{f.label}</strong>
                        {f.hint && <small>{f.hint}</small>}
                      </span>
                    </label>
                  ) : (
                    <label key={f.key} className={`${className}${f.key === 'announcement' ? ' pref-field-wide' : ''}`}>
                      <span className="pref-field-label">{f.label}</span>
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
              {dirty && (
                <div className="pref-save-bar" role="group" aria-label="حفظ التعديلات">
                  <Button type="submit" disabled={busy} icon="check">
                    مراجعة التغييرات
                  </Button>
                  <Button disabled={busy} className="quiet" onClick={() => move(tab)}>
                    تجاهل التعديلات
                  </Button>
                </div>
              )}
            </form>
          ) : (
            !error && <Notice kind="loading">تحميل الإعدادات…</Notice>
          )}
        </div>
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
