import { useEffect, useRef, useState, type FormEvent } from 'react';
import { z } from 'zod';
import { actionError, api, changePassword, logout } from '../dashboard';
import { authPath, sessionUser } from '../lib/session';
import type { SessionUser } from '../../../server/contracts/auth.js';
import { Button, Icon, Notice } from '../ui/controls';
import { entityStatuses, offerStatuses, statusLabel, statusPresentation } from '../lib/statuses';
import { offerList, priceToMinorUnits, problem, type Offer } from './model';

const profileSchema = z.object({
  businessName: z.string(),
  categoryName: z.string(),
  status: z.enum(['pending', 'approved', 'suspended', 'rejected']),
  licenseNumber: z.string().nullable().optional(),
  addressText: z.string().nullable().optional(),
  contactPhone: z.string().nullable().optional(),
  enabledModules: z.array(z.string()).default([]),
  autoPublishOffers: z.boolean().default(false),
  createdAt: z.string().optional(),
});
type Profile = z.infer<typeof profileSchema>;
type AccountView = 'menu' | 'password' | 'logout';

const offerStatusHelp: Record<Offer['status'], string> = {
  draft: 'هذه مسودة ولم تُرسل للنشر بعد.',
  pending_review: 'وصل العرض إلى إدارة المنصة للمراجعة، ولن يظهر للعملاء قبل اعتماده.',
  published: 'حالة العرض منشور؛ يظهر للعملاء من تاريخ بدايته وحتى نهاية فترة صلاحيته.',
  paused: 'العرض متوقف مؤقتاً ولا يظهر للعملاء. يمكنك طلب إعادة نشره.',
  rejected: 'لم تتم الموافقة على نشر هذا العرض. تواصل مع إدارة المنصة للاستفسار عن القرار.',
};
const offerKindLabels: Record<Offer['kind'], string> = {
  offer: 'عرض',
  service: 'خدمة',
  package: 'باقة',
};
const moduleLabels: Record<string, string> = {
  profile: 'ملف الشركة',
  offers: 'العروض والخدمات',
  stats: 'ملخص إحصاءات العروض',
  storefront: 'الظهور في المتجر',
};

function formatAmount(offer: Offer) {
  if (offer.discountPercent) return `خصم ${new Intl.NumberFormat('en-US').format(offer.discountPercent)}٪`;
  if (offer.priceMinor == null) return 'السعر غير محدد';
  const minor = BigInt(String(offer.priceMinor));
  const amount = `${(minor / 100n).toLocaleString('en-US')}.${String(minor % 100n).padStart(2, '0')}`;
  const currency = offer.currencyCode === 'YER' ? 'ريال يمني'
    : offer.currencyCode === 'SAR' ? 'ريال سعودي'
      : offer.currencyCode === 'USD' ? 'دولار أمريكي' : offer.currencyCode || '';
  return currency ? `${amount} ${currency}` : amount;
}

function formatDate(value: string | null | undefined) {
  if (!value) return '';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  return new Intl.DateTimeFormat('ar-YE-u-nu-latn', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date);
}

export function EntityPortal() {
  const [user, setUser] = useState<SessionUser>();
  const [profile, setProfile] = useState<Profile>();
  const [offers, setOffers] = useState<Offer[]>([]);
  const [offerCounts, setOfferCounts] = useState<Record<string, number>>({});
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<Offer>();
  const [profileEditing, setProfileEditing] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [accountView, setAccountView] = useState<AccountView>('menu');
  const [accountBusy, setAccountBusy] = useState(false);
  const [accountError, setAccountError] = useState('');
  const [accountSuccess, setAccountSuccess] = useState('');
  const accountDialog = useRef<HTMLDialogElement>(null);

  async function load() {
    setError('');
    setLoading(true);
    try {
      const currentUser = await sessionUser(api);
      if (!currentUser) {
        location.replace(authPath('/app/login', '/app/entity'));
        return;
      }
      setUser(currentUser);
      const profileResult: unknown = await api.request('/entity/profile');
      const nextProfile = z.object({ profile: profileSchema }).parse(profileResult).profile;
      setProfile(nextProfile);

      if (nextProfile.status === 'approved' && nextProfile.enabledModules.includes('offers')) {
        const offersResult: unknown = await api.request('/entity/offers?limit=100');
        const result = offerList.parse(offersResult);
        setOffers(result.offers);
        setOfferCounts(result.byStatus ?? {});
      } else {
        setOffers([]);
        setOfferCounts({});
      }
    } catch (cause) {
      setError(problem(cause));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, []);

  function openAccount() {
    setAccountView('menu');
    setAccountError('');
    setAccountSuccess('');
    if (!accountDialog.current?.open) accountDialog.current?.showModal();
  }

  function closeAccount() {
    if (accountBusy) return;
    accountDialog.current?.close();
  }

  async function confirmLogout() {
    if (accountBusy) return;
    setAccountBusy(true);
    setAccountError('');
    try {
      await logout();
      location.replace('/app/login');
    } catch (cause) {
      setAccountError(actionError(cause));
      setAccountBusy(false);
    }
  }

  async function submitPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (accountBusy) return;
    const form = event.currentTarget;
    const values = new FormData(form);
    const currentPassword = String(values.get('currentPassword') ?? '');
    const password = String(values.get('password') ?? '');
    const confirmation = String(values.get('confirmPassword') ?? '');
    if (password.length < 12) {
      setAccountError('كلمة المرور الجديدة يجب ألا تقل عن 12 حرفاً.');
      return;
    }
    if (password !== confirmation) {
      setAccountError('كلمتا المرور غير متطابقتين.');
      return;
    }
    if (password === currentPassword) {
      setAccountError('اختر كلمة مرور مختلفة عن الحالية.');
      return;
    }
    setAccountBusy(true);
    setAccountError('');
    try {
      await changePassword(currentPassword, password);
      setAccountSuccess('تم تحديث كلمة المرور. سيتم إنهاء الجلسة؛ سجّل الدخول مجدداً.');
      form.reset();
      window.setTimeout(() => location.replace('/app/login'), 1200);
    } catch (cause) {
      setAccountError(actionError(cause));
      setAccountBusy(false);
    }
  }

  async function createOffer(form: FormData) {
    const title = String(form.get('title') ?? '').trim();
    const description = String(form.get('description') ?? '').trim();
    const startsAt = String(form.get('startsAt') ?? '');
    const price = String(form.get('price') ?? '').trim();
    const discount = String(form.get('discount') ?? '').trim();
    if (title.length < 2 || !startsAt || (!price && !discount)) {
      setError('أدخل العنوان والتاريخ والسعر أو نسبة الخصم.');
      return;
    }
    let priceMinor: string | null = null;
    if (price) {
      try { priceMinor = priceToMinorUnits(price); }
      catch { setError('تحقق من السعر المدخل.'); return; }
    }
    const discountValue = discount ? Number(discount) : null;
    if (discountValue !== null && (!Number.isInteger(discountValue) || discountValue < 1 || discountValue > 100)) {
      setError('أدخل خصماً بين 1 و100٪.');
      return;
    }
    const startDate = new Date(startsAt);
    if (!Number.isFinite(startDate.getTime())) {
      setError('تاريخ بداية العرض غير صالح.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await api.request('/entity/offers', {
        method: 'POST',
        body: {
          title,
          description,
          kind: String(form.get('kind') ?? 'offer'),
          startsAt: startDate.toISOString(),
          endsAt: null,
          priceMinor,
          discountPercent: discountValue,
          currencyCode: 'YER',
          targetCategories: [],
        },
      });
      setCreating(false);
      setNotice(profile?.autoPublishOffers
        ? 'تم نشر العرض مباشرة حسب سياسة فئة شركتك.'
        : 'تم إرسال العرض إلى إدارة المنصة للمراجعة قبل ظهوره للعملاء.');
      await load();
    } catch (cause) {
      setError(problem(cause));
    } finally {
      setBusy(false);
    }
  }

  async function offerAction(offer: Offer, action: 'pause' | 'resume') {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await api.request('/entity/offers/' + encodeURIComponent(offer.offerId) + '/status', {
        method: 'PATCH',
        body: { action },
      });
      setNotice(action === 'pause'
        ? 'تم إيقاف العرض؛ لن يظهر للعملاء أثناء الإيقاف.'
        : offer.pausedFrom === 'published'
          ? 'تمت إعادة نشر العرض، وسيظهر للعملاء حسب تاريخ صلاحيته.'
          : 'عاد العرض إلى قائمة انتظار المراجعة، وسيظهر للعملاء بعد اعتماده.');
      await load();
    } catch (cause) {
      setError(problem(cause));
    } finally {
      setBusy(false);
    }
  }

  async function updateProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    setBusy(true); setError('');
    try {
      await api.request('/entity/profile', { method: 'PATCH', body: {
        businessName: String(values.get('businessName') ?? '').trim(),
        licenseNumber: String(values.get('licenseNumber') ?? '').trim(),
        addressText: String(values.get('addressText') ?? '').trim(),
        contactPhone: String(values.get('contactPhone') ?? '').trim(),
      } });
      setProfileEditing(false); setNotice('تم تحديث بيانات الجهة.'); await load();
    } catch (cause) { setError(problem(cause)); }
    finally { setBusy(false); }
  }

  async function updateOffer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing) return;
    const values = new FormData(event.currentTarget);
    setBusy(true); setError('');
    try {
      await api.request('/entity/offers/' + encodeURIComponent(editing.offerId), { method: 'PATCH', body: {
        title: String(values.get('title') ?? '').trim(), description: String(values.get('description') ?? '').trim(),
      } });
      setEditing(undefined); setNotice('تم تحديث العرض؛ قد يتطلب مراجعة قبل نشره.'); await load();
    } catch (cause) { setError(problem(cause)); }
    finally { setBusy(false); }
  }

  async function deleteDraft(offer: Offer) {
    if (!window.confirm('هل تريد حذف مسودة العرض نهائياً؟ لا يمكن التراجع عن هذا الإجراء.')) return;
    setBusy(true); setError('');
    try {
      await api.request('/entity/offers/' + encodeURIComponent(offer.offerId), { method: 'DELETE' });
      setNotice('تم حذف المسودة.'); await load();
    } catch (cause) { setError(problem(cause)); }
    finally { setBusy(false); }
  }

  const status = profile ? statusLabel(entityStatuses, profile.status) : '';
  const modules = (profile?.enabledModules ?? []).filter((module) => moduleLabels[module]);
  const totalOffers = offerCounts.draft !== undefined
    ? Object.values(offerCounts).reduce((sum, count) => sum + count, 0)
    : offers.length;

  return (
    <div className="entity-app-shell">
      <header className="entity-app-header">
        <a className="entity-brand" href="/app/entity" aria-label="بوابة الشركة - الصيدلية الحديثة">
          <img src="/pharmacy.svg" alt="" width="38" height="38" />
          <span>{profile?.businessName ?? 'الصيدلية الحديثة'}<small>شركة / مورّد</small></span>
        </a>
        <nav className="entity-header-nav" aria-label="التنقل في بوابة الشركة">
          <a href="#entity-overview">الرئيسية</a>
          {profile?.status === 'approved' && profile.enabledModules.includes('offers') &&
            <a href="#entity-offers">العروض والخدمات</a>}
          <a href="#entity-profile">بيانات الشركة</a>
        </nav>
        <button type="button" className="entity-header-logout" disabled={accountBusy} onClick={() => void confirmLogout()}><Icon name="logout" /> تسجيل الخروج</button>
        <button
          type="button"
          className="entity-account-trigger"
          aria-haspopup="dialog"
          onClick={openAccount}
        >
          <Icon name="user" />
          <span>حسابي</span>
          <Icon name="chevron" />
        </button>
      </header>

      {accountError && !accountDialog.current?.open && <p role="alert">{accountError}</p>}
      <main className="entity-portal">
        <section id="entity-overview" className="entity-welcome">
          <div className="entity-welcome-copy">
            <span className="entity-eyebrow">{profile?.categoryName ?? 'بوابة الشركة / المورد'}</span>
            <h1>{profile?.businessName ?? 'بوابة شركتك'}</h1>
            <p>من هنا تدير بيانات شركتك والعروض أو الخدمات التي تقدمها لعملاء الصيدلية الحديثة.</p>
            {profile && <span className={'entity-account-status ' + profile.status}>{status}</span>}
          </div>
          <div className="entity-welcome-actions">
            <Button icon="refresh" disabled={loading} onClick={() => void load()}>
              {loading ? 'جارٍ التحديث…' : 'تحديث البيانات'}
            </Button>
            <button type="button" className="entity-account-shortcut" onClick={openAccount}>
              <Icon name="user" /> حسابي وتسجيل الخروج
            </button>
          </div>
        </section>

        {error && <Notice kind="error">{error}</Notice>}
        {notice && <Notice kind="success">{notice}</Notice>}

        {loading && !profile && <Notice kind="loading">جارٍ تحميل بيانات شركتك…</Notice>}

        {profile && (
          <>
            <section className="entity-howto" aria-labelledby="entity-howto-title">
              <div className="entity-section-heading">
                <div>
                  <h2 id="entity-howto-title">ماذا يمكنك أن تفعل من هنا؟</h2>
                  <p>هذه بوابة إدارة شركتك، وليست حساب شراء مثل حساب العميل.</p>
                </div>
              </div>
              <div className="entity-howto-grid">
                <article>
                  <span className="entity-step">1</span>
                  <div><strong>بيانات الشركة</strong><p>استعرض اسم الشركة ورقم الترخيص والعنوان ووسيلة التواصل.</p></div>
                </article>
                <article>
                  <span className="entity-step">2</span>
                  <div><strong>العروض والخدمات</strong><p>أضف عرضاً أو خدمة مع السعر أو الخصم وتاريخ البداية.</p></div>
                </article>
                <article>
                  <span className="entity-step">3</span>
                  <div><strong>المراجعة والظهور</strong><p>{profile.autoPublishOffers
                    ? 'تسمح سياسة فئة شركتك بالنشر المباشر للعروض بعد إضافتها.'
                    : 'تُرسل العروض إلى إدارة المنصة للمراجعة قبل ظهورها للعملاء.'}</p></div>
                </article>
              </div>
              <div className="entity-enabled-modules">
                <strong>الخدمات المفعّلة لحسابك</strong>
                {modules.length
                  ? <div>{modules.map((module) => <span key={module}>{moduleLabels[module]}</span>)}</div>
                  : <p>لم تُفعّل وحدات إضافية لهذا الحساب بعد. راجع إدارة المنصة.</p>}
              </div>
            </section>

            <section id="entity-profile" className="entity-profile-panel" aria-labelledby="entity-profile-title">
              <div className="entity-section-heading">
                <div>
                  <h2 id="entity-profile-title">بيانات الشركة</h2>
                  <p>هذه هي البيانات المرتبطة بحساب الجهة الحالي.</p>
                </div>
                <span className={'entity-account-status ' + profile.status}>{status}</span>
              </div>
              <dl className="entity-profile-details">
                <div><dt>اسم الشركة</dt><dd>{profile.businessName}</dd></div>
                <div><dt>الفئة</dt><dd>{profile.categoryName}</dd></div>
                <div><dt>رقم الترخيص / السجل</dt><dd>{profile.licenseNumber || 'غير مسجل'}</dd></div>
                <div><dt>العنوان</dt><dd>{profile.addressText || 'غير مسجل'}</dd></div>
                <div><dt>هاتف التواصل</dt><dd dir="ltr">{profile.contactPhone || user?.phone || 'غير مسجل'}</dd></div>
                {profile.createdAt && <div><dt>تاريخ التسجيل</dt><dd>{formatDate(profile.createdAt)}</dd></div>}
              </dl>
              {profile.status === 'approved' && <>
                <Button className="quiet" disabled={busy} onClick={() => setProfileEditing(value => !value)}>{profileEditing ? 'إغلاق التعديل' : 'تعديل ملف الجهة'}</Button>
                {profileEditing && <form className="management-form" onSubmit={event => void updateProfile(event)}>
                  <label>اسم الجهة<input name="businessName" required defaultValue={profile.businessName} /></label>
                  <label>رقم الترخيص<input name="licenseNumber" defaultValue={profile.licenseNumber ?? ''} /></label>
                  <label>عنوان الجهة<input name="addressText" defaultValue={profile.addressText ?? ''} /></label>
                  <label>هاتف الجهة<input name="contactPhone" defaultValue={profile.contactPhone ?? ''} dir="ltr" /></label>
                  <Button type="submit" disabled={busy}>حفظ بيانات الجهة</Button>
                </form>}
              </>}
              {profile.status === 'pending' && <Notice kind="empty">طلب شركتك بانتظار اعتماد إدارة المنصة. ستظهر خدمات الإدارة بعد الموافقة.</Notice>}
              {profile.status === 'suspended' && <Notice kind="error">حساب الشركة موقوف حالياً. تواصل مع إدارة المنصة لمعرفة الإجراء المطلوب.</Notice>}
              {profile.status === 'rejected' && <Notice kind="error">لم تتم الموافقة على طلب الشركة. تواصل مع إدارة المنصة للاستفسار عن القرار.</Notice>}
            </section>

            {profile.status === 'approved' && profile.enabledModules.includes('offers') ? (
              <section id="entity-offers" className="entity-offers-panel" aria-labelledby="entity-offers-title">
                <div className="entity-section-heading entity-offers-heading">
                  <div>
                    <h2 id="entity-offers-title">العروض والخدمات</h2>
                    <p>تابع حالة كل عرض واعرف هل ظهر للعملاء أم ما زال تحت المراجعة.</p>
                  </div>
                  <Button icon="plus" disabled={busy} onClick={() => setCreating((value) => !value)}>
                    {creating ? 'إغلاق النموذج' : 'إضافة عرض جديد'}
                  </Button>
                </div>
                <div className="entity-offer-metrics" aria-label="ملخص العروض">
                  <div><span>كل العروض</span><strong>{totalOffers}</strong></div>
                  <div><span>منشورة</span><strong>{offerCounts.published ?? offers.filter((offer) => offer.status === 'published').length}</strong></div>
                  <div><span>بانتظار المراجعة</span><strong>{offerCounts.pending_review ?? offers.filter((offer) => offer.status === 'pending_review').length}</strong></div>
                  <div><span>موقوفة</span><strong>{offerCounts.paused ?? offers.filter((offer) => offer.status === 'paused').length}</strong></div>
                </div>
                {creating && (
                  <form className="management-form entity-create-form" onSubmit={(event) => {
                    event.preventDefault();
                    void createOffer(new FormData(event.currentTarget));
                  }}>
                    <h3>إضافة عرض أو خدمة</h3>
                    <p className="entity-form-hint">{profile.autoPublishOffers
                      ? 'سيُنشر العرض مباشرة وفق سياسة فئة شركتك.'
                      : 'سيصل العرض إلى إدارة المنصة للمراجعة قبل نشره.'}</p>
                    <div className="management-fields">
                      <label>عنوان العرض<input name="title" required minLength={2} maxLength={160} /></label>
                      <label>نوع المحتوى<select name="kind"><option value="offer">عرض</option><option value="service">خدمة</option><option value="package">باقة</option></select></label>
                      <label className="wide">التفاصيل<textarea name="description" maxLength={1000} rows={3} /></label>
                      <label>تاريخ بداية العرض<input type="datetime-local" name="startsAt" required /></label>
                      <label>السعر بالريال اليمني (اختياري)<input name="price" type="number" min="0.01" step="0.01" inputMode="decimal" /></label>
                      <label>نسبة الخصم ٪ (اختياري)<input name="discount" type="number" min="1" max="100" step="1" inputMode="numeric" /></label>
                    </div>
                    <div className="management-actions">
                      <Button type="submit" disabled={busy}>{busy ? 'جارٍ الحفظ…' : 'حفظ وإرسال العرض'}</Button>
                      <Button className="quiet" disabled={busy} onClick={() => setCreating(false)}>إلغاء</Button>
                    </div>
                  </form>
                )}
                {offers.length ? (
                  <div className="entity-offer-list">
                    {offers.map((offer) => (
                      <article className="entity-offer" key={offer.offerId}>
                        <div className="entity-offer-main">
                          <div className="entity-offer-title-row">
                            <strong>{offer.title}</strong>
                            <span className={'entity-offer-status ' + offer.status} style={{ color: statusPresentation(offerStatuses, offer.status).text, backgroundColor: statusPresentation(offerStatuses, offer.status).bg }}>{statusLabel(offerStatuses, offer.status)}</span>
                          </div>
                          <div className="entity-offer-meta">
                            <span>{offerKindLabels[offer.kind]}</span>
                            <span>{formatAmount(offer)}</span>
                            {offer.startsAt && <span>يبدأ: {formatDate(offer.startsAt)}</span>}
                            {offer.endsAt && <span>ينتهي: {formatDate(offer.endsAt)}</span>}
                          </div>
                          {offer.description && <p>{offer.description}</p>}
                          <p className="entity-offer-guidance">{offerStatusHelp[offer.status]}</p>
                        </div>
                        {editing?.offerId === offer.offerId && <form className="management-form" onSubmit={event => void updateOffer(event)}>
                          <label>عنوان العرض<input name="title" defaultValue={offer.title} required minLength={2} maxLength={160} /></label>
                          <label>تفاصيل العرض<textarea name="description" defaultValue={offer.description ?? ''} maxLength={1000} /></label>
                          <Button type="submit" disabled={busy}>حفظ التعديل</Button>
                          <Button className="quiet" disabled={busy} onClick={() => setEditing(undefined)}>إلغاء التعديل</Button>
                        </form>}
                        <div className="management-actions entity-offer-actions">
                          {offer.status !== 'rejected' && <Button className="quiet" disabled={busy} onClick={() => setEditing(offer)}>تعديل</Button>}
                          {offer.status === 'draft' && <Button className="quiet" disabled={busy} onClick={() => void deleteDraft(offer)}>حذف المسودة</Button>}
                          {offer.status === 'published' && <Button className="quiet" disabled={busy} onClick={() => void offerAction(offer, 'pause')}>إيقاف مؤقت</Button>}
                          {offer.status === 'paused' && <Button disabled={busy} onClick={() => void offerAction(offer, 'resume')}>طلب إعادة النشر</Button>}
                        </div>
                      </article>
                    ))}
                  </div>
                ) : (
                  <Notice kind="empty">لا توجد عروض حتى الآن. اضغط «إضافة عرض جديد» للبدء.</Notice>
                )}
              </section>
            ) : profile.status === 'approved' ? (
              <Notice kind="empty">حساب الشركة معتمد، لكن وحدة العروض غير مفعّلة لهذه الفئة حالياً. راجع إدارة المنصة لتفعيلها.</Notice>
            ) : null}
          </>
        )}

        <nav className="entity-mobile-dock" aria-label="التنقل السريع">
          <a href="#entity-overview"><Icon name="dashboard" /><span>الرئيسية</span></a>
          <a href="#entity-profile"><Icon name="building" /><span>بيانات الشركة</span></a>
          {profile?.status === 'approved' && profile.enabledModules.includes('offers') &&
            <a href="#entity-offers"><Icon name="gift" /><span>عروضي</span></a>}
          <button type="button" onClick={openAccount}><Icon name="user" /><span>حسابي</span></button>
        </nav>
      </main>

      <dialog
        ref={accountDialog}
        className="entity-account-dialog"
        aria-labelledby="entity-account-title"
        onCancel={(event) => { if (accountBusy) event.preventDefault(); }}
        onClose={() => {
          if (!accountBusy) {
            setAccountView('menu');
            setAccountError('');
            setAccountSuccess('');
          }
        }}
      >
        <div className="entity-account-dialog-heading">
          <div><span>إدارة الحساب</span><h2 id="entity-account-title">حساب الشركة</h2></div>
          <button type="button" aria-label="إغلاق" disabled={accountBusy} onClick={closeAccount}><Icon name="close" /></button>
        </div>
        <div className="entity-account-identity">
          <span className="entity-account-avatar"><Icon name="building" /></span>
          <div><strong>{profile?.businessName ?? user?.display_name ?? 'حساب الشركة'}</strong><small>{user?.display_name ?? 'مستخدم الشركة'} · {profile?.categoryName ?? 'جهة'}</small></div>
        </div>
        {user?.phone && <p className="entity-account-contact" dir="ltr">{user.phone}</p>}
        {accountError && <Notice kind="error">{accountError}</Notice>}
        {accountSuccess && <Notice kind="success">{accountSuccess}</Notice>}
        {!accountSuccess && accountView === 'menu' && (
          <div className="entity-account-actions">
            <button type="button" onClick={() => { setAccountView('password'); setAccountError(''); }}><Icon name="lock" /> تغيير كلمة المرور</button>
            <button type="button" className="danger" onClick={() => { setAccountView('logout'); setAccountError(''); }}><Icon name="logout" /> تسجيل الخروج</button>
          </div>
        )}
        {!accountSuccess && accountView === 'logout' && (
          <section className="entity-logout-confirm">
            <h3>تأكيد تسجيل الخروج</h3>
            <p>هل تريد إنهاء جلسة حساب الشركة على هذا الجهاز؟</p>
            <div className="management-actions">
              <Button className="quiet" disabled={accountBusy} onClick={() => setAccountView('menu')}>رجوع</Button>
              <Button disabled={accountBusy} onClick={() => void confirmLogout()}>{accountBusy ? 'جارٍ تسجيل الخروج…' : 'تأكيد تسجيل الخروج'}</Button>
            </div>
          </section>
        )}
        {!accountSuccess && accountView === 'password' && (
          <form className="entity-password-form" onSubmit={(event) => void submitPassword(event)}>
            <label>كلمة المرور الحالية<input type="password" name="currentPassword" required maxLength={1024} autoComplete="current-password" disabled={accountBusy} /></label>
            <label>كلمة المرور الجديدة<input type="password" name="password" required minLength={12} maxLength={1024} autoComplete="new-password" disabled={accountBusy} /></label>
            <label>تأكيد كلمة المرور الجديدة<input type="password" name="confirmPassword" required minLength={12} maxLength={1024} autoComplete="new-password" disabled={accountBusy} /></label>
            <p>استخدم 12 حرفاً على الأقل، ثم سجّل الدخول مجدداً.</p>
            <div className="management-actions">
              <Button className="quiet" disabled={accountBusy} onClick={() => setAccountView('menu')}>إلغاء</Button>
              <Button type="submit" disabled={accountBusy}>{accountBusy ? 'جارٍ الحفظ…' : 'حفظ كلمة المرور'}</Button>
            </div>
          </form>
        )}
      </dialog>
    </div>
  );
}
