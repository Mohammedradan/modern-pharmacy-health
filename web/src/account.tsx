import { useEffect, useState, type FormEvent } from 'react';
import { actionError, changePassword, logout, switchBranch, type Profile } from './dashboard';
import { Button, Icon, Notice } from './ui/controls';
import { DialogActions, DialogFrame } from './ui/dialog';
import { canLeave, useUnsavedGuard } from './ui/unsaved';
import { summarizeRoles } from './lib/role-summary';
import './account.css';

type View = 'branches' | 'profile' | 'password' | 'logout';
const titles = {
  branches: 'اختيار الفرع',
  profile: 'حسابي',
  password: 'تغيير كلمة المرور',
  logout: 'تسجيل الخروج',
};

export function AccountControls({ profile, refresh }: { profile: Profile; refresh: () => void }) {
  const { branches, activeBranchId, name, role } = profile;
  const active = branches.find((b) => b.id === activeBranchId);
  const roleSummary = summarizeRoles(role);
  const [darkMode, setDarkMode] = useState(() => document.documentElement.dataset.theme === 'dark');
  useEffect(() => {
    document.documentElement.dataset.theme = darkMode ? 'dark' : 'light';
    try { localStorage.setItem('pharmacy-theme', darkMode ? 'dark' : 'light'); } catch { /* Theme remains active for this page session. */ }
  }, [darkMode]);
  const [shown, setShown] = useState(false);
  const [view, setView] = useState<View>('profile');
  const guard = useUnsavedGuard(view);
  const [selection, setSelection] = useState(activeBranchId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  function open(next: View) {
    setError('');
    setView(next);
    setSelection(activeBranchId);
    setShown(true);
  }
  function close() {
    if (uncertain) refresh();
    setUncertain(false);
    setShown(false);
    setView('profile');
    setError('');
  }
  async function activate(branchId: string) {
    if (busy || !(await canLeave('تبديل الفرع يعيد تحميل الصفحة، وستفقد البيانات التي لم تحفظها.'))) return;
    await run(() => switchBranch(branchId));
  }
  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await action();
      if (view === 'branches') {
        setBusy(false);
        close();
        refresh();
      } else if (view === 'logout') location.replace('/app/login');
      else {
        setSuccess(true);
        setTimeout(() => location.replace('/app/login'), 1200);
      }
    } catch (err) {
      setError(actionError(err));
      setBusy(false);
      // A lost PATCH response does not mean the preference stayed unchanged.
      if (view === 'branches') setUncertain(true);
    }
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const current = String(values.get('currentPassword'));
    const password = String(values.get('password'));
    if (password !== values.get('confirmPassword')) return setError('كلمتا المرور غير متطابقتين.');
    if (current === password) return setError('اختر كلمة مرور مختلفة عن الحالية.');
    form.reset();
    guard.reset();
    void run(() => changePassword(current, password));
  }
  return (
    <>
      <button
        className="branch"
        aria-label={'الفرع النشط: ' + (active?.name ?? 'اختيار الفرع')}
        aria-haspopup="dialog"
        onClick={() => open('branches')}
      >
        <Icon name="pin" />
        <span>{active?.name ?? 'اختيار الفرع'}</span>
        <Icon name="chevron" />
      </button>
      <button
        className="account-logout-shortcut"
        type="button"
        aria-label="تسجيل الخروج مباشرة"
        title="تسجيل الخروج"
        onClick={() => open('logout')}
      >
        <Icon name="logout" />
        <span>تسجيل الخروج</span>
      </button>
      <button
        className="account"
        aria-label="حسابي"
        aria-haspopup="dialog"
        onClick={() => open('profile')}
      >
        <span>{name.slice(0, 1)}</span>
        <div>
          {name}
          <small className="account-role" title={roleSummary.title} aria-label={roleSummary.title}><span>{roleSummary.visible}</span>{roleSummary.remaining > 0 && <span className="account-role-count">+{roleSummary.remaining}</span>}</small>
        </div>
      </button>
      {shown && (
        <DialogFrame
          className="workspace-dialog"
          title={titles[view]}
          busy={busy}
          dismissible={view === 'profile'}
          guard={guard}
          scrollKey={view}
          onClose={close}
        >
          {error && <Notice kind="error">{error}</Notice>}
          {success ? (
            <Notice kind="success">تم تغيير كلمة المرور. سجّل الدخول مجددًا.</Notice>
          ) : uncertain ? (
            <Button icon="refresh" onClick={close}>
              إعادة تحميل الفرع النشط
            </Button>
          ) : (
            <>
              {view === 'branches' && (
                <>
                  <p>اختر الفرع الذي تريد عرض بياناته في المنصة.</p>
                  <fieldset disabled={busy} aria-label="الفروع المتاحة" data-unguarded>
                    {branches.map((b) => (
                      <label key={b.id}>
                        <input
                          type="radio"
                          name="branch"
                          value={b.id}
                          checked={selection === b.id}
                          onChange={() => setSelection(b.id)}
                        />
                        <span>
                          {b.name}
                          <small>{b.code}</small>
                        </span>
                        {activeBranchId === b.id && <strong>نشط</strong>}
                      </label>
                    ))}
                  </fieldset>
                  {!branches.length ? (
                    <Notice kind="empty">لا توجد فروع متاحة لهذا الحساب.</Notice>
                  ) : (
                    <Button
                      icon="branches"
                      disabled={busy || !selection || selection === activeBranchId}
                      onClick={() => selection && void activate(selection)}
                    >
                      {busy ? 'جارٍ التبديل…' : 'تفعيل الفرع'}
                    </Button>
                  )}
                </>
              )}
              {view === 'profile' && (
                <>
                  <div className="identity">
                    <Icon name="user" />
                    <div>
                      {name}
                      <small>{role}</small>
                    </div>
                  </div>
                  <button onClick={() => open('branches')}>
                    <Icon name="pin" />
                    {active?.name ?? 'اختيار الفرع'}
                    <Icon name="chevron" />
                  </button>
                  <button type="button" onClick={() => setDarkMode((value) => !value)}>
                    <Icon name={darkMode ? 'sun' : 'moon'} />
                    {darkMode ? 'الوضع النهاري' : 'الوضع الليلي'}
                  </button>
                  <button onClick={() => open('password')}>
                    <Icon name="lock" />
                    تغيير كلمة المرور
                    <Icon name="chevron" />
                  </button>
                  <button className="exit" onClick={() => open('logout')}>
                    <Icon name="logout" />
                    تسجيل الخروج
                  </button>
                </>
              )}
              {view === 'logout' && (
                <>
                  <p>هل تريد تسجيل الخروج من هذا الجهاز؟</p>
                  <DialogActions>
                    <Button
                      disabled={busy}
                      onClick={async () => {
                        if (await canLeave()) await run(logout);
                      }}
                    >
                      تسجيل الخروج
                    </Button>
                    <Button className="quiet" disabled={busy} onClick={() => open('profile')}>
                      إلغاء
                    </Button>
                  </DialogActions>
                </>
              )}
              {view === 'password' && (
                <form onSubmit={submit}>
                  <label>
                    كلمة المرور الحالية
                    <input
                      type="password"
                      required
                      autoComplete="current-password"
                      name="currentPassword"
                      maxLength={1024}
                      disabled={busy}
                    />
                  </label>
                  <label>
                    كلمة المرور الجديدة
                    <input
                      type="password"
                      required
                      autoComplete="new-password"
                      name="password"
                      minLength={12}
                      maxLength={1024}
                      disabled={busy}
                    />
                  </label>
                  <label>
                    تأكيد كلمة المرور الجديدة
                    <input
                      type="password"
                      required
                      autoComplete="new-password"
                      name="confirmPassword"
                      minLength={12}
                      maxLength={1024}
                      disabled={busy}
                    />
                  </label>
                  <p>استخدم 12 حرفًا على الأقل. ستحتاج إلى تسجيل الدخول مجددًا بعد الحفظ.</p>
                  <DialogActions>
                    <Button type="submit" disabled={busy}>
                      حفظ التغيير
                    </Button>
                    <Button className="quiet" disabled={busy} onClick={() => open('profile')}>
                      إلغاء
                    </Button>
                  </DialogActions>
                </form>
              )}
            </>
          )}
        </DialogFrame>
      )}
    </>
  );
}
