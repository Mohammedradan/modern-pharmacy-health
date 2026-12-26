import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api } from '../lib/platform-api';
import { Icon } from '../ui/controls';
import { authPath, safeReturnTo } from '../../../server/public/platform-session.js';
import { branches, choices, resume, submit, issue, type Category, type Mode } from './model';
import './access.css';

const titles = { login: 'تسجيل الدخول', register: 'إنشاء حساب', enroll: 'تفعيل الحساب' };
function Secret({
  name,
  label,
  min,
  initial,
}: {
  name: string;
  label: string;
  min: number;
  initial?: string;
}) {
  const [visible, show] = useState(false);
  const token = name === 'enrollmentToken';
  return (
    <div>
      <label htmlFor={name}>{label}</label>
      <div className="ac-secret">
        <input
          required
          id={name}
          name={name}
          dir="ltr"
          type={visible ? 'text' : 'password'}
          spellCheck={false}
          autoComplete={token ? 'off' : min === 1 ? 'current-password' : 'new-password'}
          defaultValue={initial}
          minLength={min}
          maxLength={token ? 128 : 1024}
        />
        <button
          type="button"
          aria-label={(visible ? 'إخفاء ' : 'إظهار ') + label}
          onClick={() => show(!visible)}
        >
          <Icon name={visible ? 'eye-off' : 'eye'} />
        </button>
      </div>
    </div>
  );
}
function Registration({
  list,
  selected,
  select,
}: {
  list: Category[];
  selected: Category;
  select: (c: Category) => void;
}) {
  const [options, set] = useState<{ id: string; name: string }[] | null>();
  const customer = selected.kind === 'customer';
  useEffect(() => {
    if (!customer) return;
    let live = true;
    api
      .request('/storefront/branches')
      .then((r) => branches.parse(r).branches)
      .then(
        (rows) => {
          if (live) set(rows);
        },
        () => {
          if (live) set(null);
        },
      );
    return () => {
      live = false;
    };
  }, [customer]);
  return (
    <>
      <label>
        نوع الحساب
        <select value={selected.code} onChange={(e) => select(list.find((c) => c.code === e.target.value)!)}>
          {list.map((c) => (
            <option key={c.code} value={c.code}>
              {c.nameAr}
            </option>
          ))}
        </select>
      </label>
      <div role="status" className="ac-hint">
        {selected.description && <p>{selected.description}</p>}
        {selected.requiresAdminApproval
          ? 'يحتاج الطلب إلى موافقة الإدارة قبل تسجيل الدخول.'
          : 'يمكنك الدخول مباشرة بعد اكتمال التسجيل.'}
      </div>
      <label>
        {customer ? 'الاسم الكامل' : 'اسم المسؤول'}
        <input name="ownerName" required autoComplete="name" minLength={2} maxLength={120} />
      </label>
      <label>
        رقم الهاتف
        <input
          name="phone"
          dir="ltr"
          type="tel"
          placeholder="77x xxx xxx"
          required
          autoComplete="tel"
          maxLength={32}
        />
      </label>
      <label>
        البريد الإلكتروني (اختياري)
        <input name="email" type="email" dir="ltr" autoComplete="email" maxLength={254} />
      </label>
      {customer ? (
        <label>
          فرع الصيدلية
          <select required name="branchId" defaultValue="">
            <option value="">
              {options === undefined
                ? 'تحميل الفروع…'
                : options?.length
                  ? 'اختر الفرع'
                  : 'لا توجد فروع متاحة. أعد تحميل الصفحة.'}
            </option>
            {options?.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        </label>
      ) : (
        selected.customFields.map((f) => (
          <label key={selected.code + ':' + f.key}>
            {f.label}
            {!f.required && ' (اختياري)'}
            <input
              name={'extra-' + f.key}
              type={f.type === 'date' ? 'date' : 'text'}
              required={f.required}
              maxLength={f.maxLength}
            />
          </label>
        ))
      )}
    </>
  );
}
function linkData() {
  const query = new URLSearchParams(location.search),
    fragment = new URLSearchParams(location.hash.slice(1));
  const read = (key: string) => fragment.get(key) || query.get(key) || '';
  return {
    target: safeReturnTo(query.get('returnTo')),
    account: read('userId') || read('identifier'),
    token: read('enrollmentToken'),
  };
}
export default function Access({ mode }: { mode: Mode }) {
  const [link, update] = useState(linkData);
  const [phase, set] = useState<'loading' | 'failed' | 'ready' | 'pending' | 'uncertain' | 'closed'>(
    'loading',
  );
  const [list, fill] = useState<Category[]>([]),
    [selected, select] = useState<Category>();
  const [error, warn] = useState(''),
    [busy, wait] = useState(false),
    lock = useRef(false);
  const login = mode === 'login',
    register = mode === 'register',
    enroll = mode === 'enroll';
  const min = login ? 1 : register ? 8 : 12;
  const href = (page: Mode) => authPath('/app/' + page, link.target);
  useEffect(() => {
    document.title = titles[mode] + ' | الصيدلية الحديثة';
    if (enroll && (location.search || location.hash))
      history.replaceState(null, '', authPath('/app/enroll', link.target));
    if (phase !== 'loading') return;
    let live = true;
    async function init() {
      try {
        const path = await resume(link.target);
        if (!live) return;
        if (path) return location.replace(path);
        if (register) {
          const rows = choices(await api.request('/bootstrap/config?workspace=1'));
          if (!live) return;
          if (!rows.length) return set('closed');
          fill(rows);
          select(rows[0]);
        }
        set('ready');
      } catch {
        if (live) set('failed');
      }
    }
    void init();
    return () => {
      live = false;
    };
  }, [phase, mode, register, enroll, link.target]);
  async function send(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (lock.current) return;
    const data = new FormData(e.currentTarget);
    lock.current = true;
    wait(true);
    warn('');
    try {
      const result = await submit(mode, data, selected);
      update({ ...link, token: '', account: '' });
      if (result === 'verify') {
        const path = await resume(link.target).catch(() => null);
        if (path) return location.replace(path);
      }
      set(result === 'pending' ? 'pending' : 'uncertain');
      window.scrollTo(0, 0);
    } catch (err) {
      warn(issue(err, mode));
      lock.current = false;
      wait(false);
    }
  }
  return (
    <main className={'access ac-' + mode}>
      <div className="ac-frame">
        <div className="ac-pane">
          <div className="ac-top">
            <strong>
              <img alt="" src="/pharmacy.svg" width="36" height="36" />
              الصيدلية الحديثة
            </strong>
            <a href="/app/store">
              <Icon name="store" />
              المتجر
            </a>
          </div>
          <h1>
            {phase === 'pending'
              ? 'طلبك قيد المراجعة'
              : phase === 'uncertain'
                ? 'تعذّر تأكيد الجلسة'
                : titles[mode]}
          </h1>
          {phase === 'loading' && <p role="status">جارٍ التحقق من الجلسة…</p>}
          {phase === 'failed' && (
            <>
              <p role="alert">تعذّر التحقق من الجلسة أو تحميل البيانات. تحقق من اتصالك.</p>
              <button className="ac-go" onClick={() => set('loading')}>
                إعادة المحاولة
              </button>
            </>
          )}
          {phase === 'closed' && <p role="status">لا توجد فئات متاحة للتسجيل حاليًا.</p>}
          {phase === 'pending' && (
            <p role="status">
              تم استلام طلبك. يمكنك تسجيل الدخول بعد موافقة الإدارة. لا حاجة لإرسال الطلب مجددًا.
            </p>
          )}
          {phase === 'uncertain' && (
            <p role="alert">
              ربما اكتمل الطلب. تحقق من اتصالك والسماح بملفات تعريف الارتباط، ثم افتح صفحة الدخول للتحقق من
              الجلسة.{' '}
              {enroll
                ? 'قد يكون الرمز استُخدم بالفعل. جرّب كلمة المرور الجديدة.'
                : register
                  ? 'لا تكرر التسجيل قبل مراجعة الصيدلية.'
                  : ''}
            </p>
          )}
          {phase === 'ready' && (
            <>
              <p className="ac-intro">
                {login
                  ? 'أدخل رقم هاتفك أو بريدك الإلكتروني للمتابعة.'
                  : register
                    ? 'اختر نوع الحساب وأكمل بياناتك.'
                    : 'رمز التفعيل صالح لمرة واحدة. لا تشاركه مع أحد.'}
              </p>
              <form
                method="post"
                onSubmit={send}
                onInput={() => warn('')}
                onInvalid={(event) => {
                  const input = event.target as HTMLInputElement;
                  const validity = input.validity;
                  input.setCustomValidity(
                    validity.valueMissing
                      ? 'هذا الحقل مطلوب.'
                      : validity.tooShort
                        ? `الحد الأدنى ${input.minLength} أحرف.`
                        : validity.typeMismatch
                          ? 'تحقق من صيغة البيانات.'
                          : '',
                  );
                }}
                onInputCapture={(event) => (event.target as HTMLInputElement).setCustomValidity('')}
              >
                <fieldset disabled={busy}>
                  {login && (
                    <label>
                      رقم الهاتف أو البريد الإلكتروني
                      <input name="identifier" dir="ltr" autoComplete="username" maxLength={254} required />
                    </label>
                  )}
                  {register && selected && (
                    <Registration
                      list={list}
                      selected={selected}
                      select={(c) => {
                        select(c);
                        warn('');
                      }}
                    />
                  )}
                  {enroll && (
                    <>
                      <label>
                        معرّف الحساب أو الهاتف أو البريد الإلكتروني
                        <input
                          name="account"
                          dir="ltr"
                          defaultValue={link.account}
                          autoComplete="off"
                          required
                          maxLength={254}
                        />
                      </label>
                      <Secret name="enrollmentToken" label="رمز التفعيل" initial={link.token} min={32} />
                    </>
                  )}
                  <Secret name="password" label={enroll ? 'كلمة المرور الجديدة' : 'كلمة المرور'} min={min} />
                  {!login && (
                    <>
                      <small>{min} أحرف على الأقل</small>
                      <Secret name="passwordConfirm" label="تأكيد كلمة المرور" min={min} />
                    </>
                  )}
                  {error && <p role="alert">{error}</p>}
                  <button className="ac-go" type="submit">
                    {busy ? 'جارٍ التحقق…' : titles[mode]}
                    <Icon name="arrow" />
                  </button>
                </fieldset>
              </form>
            </>
          )}
          {login && phase === 'ready' ? (
            <div className="ac-links">
              <a href={href('register')}>
                <Icon name="signup" />
                إنشاء حساب
              </a>
              <a href={href('enroll')}>
                <Icon name="lock" />
                تفعيل الحساب
              </a>
            </div>
          ) : (
            (!login || phase === 'uncertain') && (
              <a className="ac-back" href={href('login')}>
                العودة إلى تسجيل الدخول
              </a>
            )
          )}
        </div>
        <div className="ac-art" aria-hidden="true">
          <div>
            خدمات الصيدلية
            <br />
            <span>في مكان واحد</span>
          </div>
        </div>
      </div>
      <p className="ac-note">
        <Icon name="info" />
        بيئة تجريبية. استخدم بيانات وهمية فقط.
      </p>
    </main>
  );
}
