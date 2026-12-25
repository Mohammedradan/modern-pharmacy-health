import './management.css';
import { confirmAction } from '../ui/confirm';
import { useEffect, useState, type FormEvent } from 'react';
import { z } from 'zod';
import { actionError, api, changePassword, logout } from '../dashboard';
import { authPath, sessionUser } from '../lib/session';
import type { SessionUser } from '../../../server/contracts/auth.js';
import { Button, Icon, Notice, SearchField } from '../ui/controls';
import { DialogActions, DialogCancel, DialogFrame } from '../ui/dialog';
import { confirmDiscard, useUnsavedChanges, useUnsavedGuard } from '../ui/unsaved';
import { entityStatuses, offerStatuses, statusLabel } from '../lib/statuses';
import { currencyDisplay, formatDateTime } from '../lib/formatters';
import { formatOfferPrice, numberText, offerList, priceMinorInput, problem, type Offer } from './model';
import { PartnerIntegrationPanel } from './PartnerIntegrationPanel';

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
  partner_inbound: 'صندوق الطلبات الواردة',
  partner_purchasing: 'مشترياتي وطلبات التبادل',
};

const partnerItemSchema = z.object({
  name: z.string().optional(),
  sku: z.string().optional(),
  unitName: z.string().optional(),
  amountMinor: z.string().optional(),
  unitPriceMinor: z.string().optional(),
  quantityNumerator: z.string().optional(),
  quantityDenominator: z.string().optional(),
  currencyCode: z.string().optional(),
  kind: z.string().optional(),
});
export const partnerInboundRowSchema = z.object({
  id: z.string(),
  sourceType: z.enum(['wholesale_exchange', 'customer_order', 'treatment_request']),
  sourceLabel: z.string(),
  sourceRef: z.string().nullable().optional(),
  senderBusinessName: z.string().nullable().optional(),
  senderAreaText: z.string().nullable().optional(),
  items: z.array(partnerItemSchema),
  currencyCode: z.string(),
  status: z.enum(['pending', 'accepted', 'rejected', 'expired']),
  decisionReason: z.string().nullable().optional(),
  returnBadge: z.string().nullable().optional(),
  createdAt: z.string(),
  expiresAt: z.string(),
});
export type PartnerInboundRow = z.infer<typeof partnerInboundRowSchema>;
const partnerInboxSchema = z.object({
  rows: z.array(partnerInboundRowSchema),
  counts: z.record(z.string(), z.number()),
});
const partnerCatalogSchema = z.object({
  items: z.array(z.object({
    productId: z.string(), productUnitId: z.string(), sku: z.string(), name: z.string(), unitName: z.string(),
    amountMinor: z.string(), currencyCode: z.string(),
    barcode: z.string().nullable().optional(), requiresPrescription: z.boolean(),
  })),
});
const partnerDirectorySchema = z.object({
  partners: z.array(z.object({ profileId: z.string(), businessName: z.string(),
    areaText: z.string().nullable().optional() })),
});
const partnerActivitySchema = z.object({
  purchases: z.array(z.object({ id: z.string(), orderNumber: z.string(), status: z.string(),
    currencyCode: z.string(), submittedAt: z.string() })),
  exchanges: z.array(z.object({ id: z.string(), status: z.string(),
    decisionReason: z.string().nullable().optional(), currencyCode: z.string(),
    createdAt: z.string(), expiresAt: z.string(), targetBusinessName: z.string(),
    targetAreaText: z.string().nullable().optional() })),
});
const partnerSourceLabels: Record<PartnerInboundRow['sourceType'], string> = {
  wholesale_exchange: 'تبادل مع صيدلية شريكة',
  customer_order: 'طلب عميل',
  treatment_request: 'طلب علاج',
};
function idempotencyKey(prefix: string) {
  return prefix + '-' + Array.from(crypto.getRandomValues(new Uint8Array(12)), (v) => v.toString(16).padStart(2, '0')).join('');
}
function partnerLineText(item: z.infer<typeof partnerItemSchema>) {
  return [item.name, item.sku, item.unitName,
    item.quantityNumerator ? item.quantityNumerator + '/' + (item.quantityDenominator ?? '1') : '',
    item.amountMinor ?? item.unitPriceMinor].filter(Boolean).join(' · ');
}

function formatDate(value: string | null | undefined) {
  if (!value || !Number.isFinite(new Date(value).getTime())) return '';
  return formatDateTime(value);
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
  const [accountOpen, setAccountOpen] = useState(false);
  const accountGuard = useUnsavedGuard(accountView);
  // Partner pharmacist workspace: one unified inbox plus purchasing/exchange tools.
  const [inbox, setInbox] = useState<z.infer<typeof partnerInboxSchema>>();
  const [inboxFilter, setInboxFilter] = useState<'pending' | 'accepted' | 'rejected' | 'expired' | 'all'>('pending');
  const [partnerCatalog, setPartnerCatalog] = useState<z.infer<typeof partnerCatalogSchema>>();
  const [partnerDirectory, setPartnerDirectory] = useState<z.infer<typeof partnerDirectorySchema>>();
  const [partnerActivity, setPartnerActivity] = useState<z.infer<typeof partnerActivitySchema>>();
  const [decision, setDecision] = useState<{ row: PartnerInboundRow; action: 'accept' | 'reject' } | null>(null);
  const [decisionError, setDecisionError] = useState('');
  const decisionGuard = useUnsavedGuard(decision?.row.id ?? null);
  const [partnerForm, setPartnerForm] = useState<'purchase' | 'exchange' | null>(null);
  const partnerFormGuard = useUnsavedGuard(partnerForm);
  const [partnerFormError, setPartnerFormError] = useState('');
  const [partnerNotice, setPartnerNotice] = useState('');
  const isPartner = (profile?.enabledModules ?? []).includes('partner_inbound')
    && (profile?.enabledModules ?? []).includes('partner_purchasing');
  // Only the inline profile form carries page-level dirty state; each offer
  // dialog owns a guard so a close path can never prompt twice.
  const [dirtyForm, setDirtyForm] = useState<'profile'>();
  useUnsavedChanges(dirtyForm !== undefined);
  const createOfferGuard = useUnsavedGuard(creating ? 'create' : null);
  const editOfferGuard = useUnsavedGuard(editing?.offerId ?? null);
  const [offerFilter, setOfferFilter] = useState<'all' | Offer['status']>('all');
  const [offerQuery, setOfferQuery] = useState('');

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
        const offersResult: unknown = await api.request('/entity/offers?limit=100&workspace=1');
        const result = offerList.parse(offersResult);
        setOffers(result.offers);
        setOfferCounts(result.byStatus ?? {});
      } else {
        setOffers([]);
        setOfferCounts({});
      }
      if (nextProfile.enabledModules.includes('partner_inbound') &&
          nextProfile.enabledModules.includes('partner_purchasing')) {
        await loadPartnerWorkspace(nextProfile);
      }
    } catch (cause) {
      setError(problem(cause));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, []);
  useEffect(() => {
    if (isPartner && profile?.status === 'approved') void loadPartnerInbox(inboxFilter);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inboxFilter, isPartner, profile?.status]);

  async function loadPartnerInbox(status: typeof inboxFilter) {
    try {
      const raw: unknown = await api.request('/partner/inbox?status=' + encodeURIComponent(status));
      setInbox(partnerInboxSchema.parse(raw));
    } catch (cause) { setError(problem(cause)); }
  }
  async function loadPartnerWorkspace(nextProfile?: Profile) {
    if (nextProfile && !nextProfile.enabledModules.includes('partner_purchasing')) return;
    try {
      const [catalogRaw, directoryRaw, activityRaw] = await Promise.all([
        api.request('/partner/catalog?limit=100'),
        api.request('/partner/directory'),
        api.request('/partner/purchases?limit=50'),
      ]);
      setPartnerCatalog(partnerCatalogSchema.parse(catalogRaw));
      setPartnerDirectory(partnerDirectorySchema.parse(directoryRaw));
      setPartnerActivity(partnerActivitySchema.parse(activityRaw));
    } catch (cause) { setError(problem(cause)); }
  }
  async function submitDecision(form: FormData) {
    if (!decision) return;
    const reason = String(form.get('reason') ?? '').trim();
    if (decision.action === 'reject' && (reason.length < 8 || reason.length > 500)) {
      setDecisionError('سبب الرفض يجب أن يكون بين 8 و500 حرف.');
      return;
    }
    setBusy(true); setDecisionError(''); setPartnerNotice('');
    try {
      await api.request('/partner/inbox/' + encodeURIComponent(decision.row.id) + '/decision', {
        method: 'POST',
        body: { decision: decision.action, ...(decision.action === 'reject' ? { reason } : {}) },
        idempotencyKey: idempotencyKey('partner-decision'),
      });
      setDecision(null);
      setPartnerNotice(decision.action === 'accept' ? 'تم قبول الطلب الوارد.' : 'تم رفض الطلب وإعادته إلى قائمة الصيادلة الداخليين.');
      await loadPartnerInbox(inboxFilter);
    } catch (cause) { setDecisionError(problem(cause)); }
    finally { setBusy(false); }
  }
  async function submitPartnerForm(form: FormData) {
    if (!partnerForm) return;
    const target = String(form.get('targetProfileId') ?? '').trim();
    const selected = form.getAll('line').map(String);
    if (!selected.length) { setPartnerFormError('اختر صنفاً واحداً على الأقل.'); return; }
    const lines = selected.map((productId) => {
      const unit = partnerCatalog?.items.find((item) => item.productId === productId);
      return {
        productUnitId: unit?.productUnitId,
        quantityNumerator: '1', quantityDenominator: '1',
        ...(partnerForm === 'exchange' && unit ? { unitPriceMinor: unit.amountMinor } : {}),
      };
    }).filter((line) => Boolean(line.productUnitId));
    setBusy(true); setPartnerFormError(''); setPartnerNotice('');
    try {
      if (partnerForm === 'purchase') {
        await api.request('/partner/purchases', { method: 'POST',
          body: { lines }, idempotencyKey: idempotencyKey('partner-purchase') });
        setPartnerNotice('تم إرسال طلب الشراء بالجملة بأسعار الجملة المجمّدة.');
      } else {
        if (!target) { setPartnerFormError('اختر الصيدلية الشريكة المستهدفة.'); setBusy(false); return; }
        await api.request('/partner/exchanges', { method: 'POST',
          body: { targetProfileId: target, lines, currencyCode: partnerCatalog?.items[0]?.currencyCode ?? 'YER' },
          idempotencyKey: idempotencyKey('partner-exchange') });
        setPartnerNotice('تم إرسال طلب التبادل إلى الصندوق الوارد للطرف الآخر.');
      }
      setPartnerForm(null);
      await loadPartnerWorkspace();
    } catch (cause) { setPartnerFormError(problem(cause)); }
    finally { setBusy(false); }
  }

  function openAccount() {
    setAccountView('menu');
    setAccountError('');
    setAccountSuccess('');
    setAccountOpen(true);
  }

  function closeAccount() {
    if (accountBusy) return;
    setAccountOpen(false);
    setAccountView('menu');
    setAccountError('');
    setAccountSuccess('');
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
      accountGuard.reset();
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
      try { priceMinor = priceMinorInput(price); }
      catch { setError('تحقق من السعر المدخل.'); return; }
    }
    const discountValue = discount ? Number(discount) : null;
    if (discountValue !== null && (!Number.isInteger(discountValue) || discountValue < 1 || discountValue > 100)) {
      setError('أدخل خصماً بين 1 و100%.');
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

  /** Close or swap an open form; ask first when one holds typed data. */
  async function leaveForm() {
    if (dirtyForm && !(await confirmDiscard())) return false;
    setDirtyForm(undefined);
    if (!(await createOfferGuard.leave())) return false;
    if (!(await editOfferGuard.leave())) return false;
    return true;
  }

  async function offerAction(offer: Offer, action: 'pause' | 'resume') {
    const pausing = action === 'pause';
    if (!(await confirmAction(
      pausing
        ? `سيختفي العرض «${offer.title}» عن العملاء فورًا حتى تطلب إعادة نشره.`
        : `سيُطلب إعادة نشر العرض «${offer.title}» ليظهر للعملاء بعد اعتماده أو خلال فترة صلاحيته.`,
      { title: pausing ? 'إيقاف العرض مؤقتًا' : 'طلب إعادة النشر', confirmLabel: pausing ? 'إيقاف العرض' : 'إعادة النشر', destructive: pausing },
    ))) return;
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
      setProfileEditing(false); setDirtyForm(undefined); setNotice('تم تحديث بيانات الجهة.'); await load();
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
    if (!(await confirmAction('هل تريد حذف مسودة العرض نهائياً؟ لا يمكن التراجع عن هذا الإجراء.', {
      title: 'حذف مسودة العرض',
      confirmLabel: 'حذف المسودة',
      destructive: true,
    }))) return;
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
  const filterChips: Array<{ key: 'all' | Offer['status']; label: string }> = [
    { key: 'all', label: 'الكل' },
    ...(['published', 'pending_review', 'paused', 'draft', 'rejected'] as const)
      .map((key) => ({ key, label: statusLabel(offerStatuses, key) })),
  ];
  const chipCount = (key: 'all' | Offer['status']) => key === 'all'
    ? offers.length
    : offers.filter((row) => row.status === key).length;
  const needle = offerQuery.trim();
  const visibleOffers = offers.filter((row) =>
    (offerFilter === 'all' || row.status === offerFilter)
    && (!needle || row.title.includes(needle) || (row.description ?? '').includes(needle)));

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
          {isPartner && profile?.status === 'approved' && <>
            <a href="#entity-partner-inbound">الصندوق الوارد</a>
            <a href="#entity-partner-catalog">أسعار الجملة</a>
            <a href="#entity-partner-purchasing">مشترياتي وتبادلي</a>
          </>}
          <a href="#entity-profile">بيانات الشركة</a>
        </nav>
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

      {accountError && !accountOpen && <p role="alert">{accountError}</p>}
      <main className="entity-portal">
        <section id="entity-overview" className="entity-welcome">
          <div className="entity-welcome-copy">
            <span className="entity-eyebrow">{profile?.categoryName ?? 'بوابة الشركة / المورد'}</span>
            <h1>{profile?.businessName ?? 'بوابة شركتك'}</h1>
            <p>من هنا تدير بيانات شركتك والعروض أو الخدمات التي تقدمها لعملاء الصيدلية الحديثة.</p>
            {profile && <span className={'entity-account-status status-badge ' + profile.status}>{status}</span>}
          </div>
          <div className="entity-welcome-actions">
            <Button className="quiet management-refresh" icon="refresh" disabled={loading} onClick={() => void load()}>
              {loading ? 'جارٍ التحديث…' : 'تحديث'}
            </Button>
          </div>
        </section>

        {error && !creating && !editing && <Notice kind="error">{error}</Notice>}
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
                <span className={'entity-account-status status-badge ' + profile.status}>{status}</span>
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
                <Button className="quiet" disabled={busy} onClick={async () => { if (await leaveForm()) { setCreating(false); setEditing(undefined); setProfileEditing(!profileEditing); } }}>{profileEditing ? 'إغلاق التعديل' : 'تعديل ملف الجهة'}</Button>
                {profileEditing && <form className="management-form" onChange={() => setDirtyForm('profile')} onSubmit={event => void updateProfile(event)}>
                  <label>اسم الجهة<input name="businessName" required defaultValue={profile.businessName} /></label>
                  <label>رقم الترخيص<input name="licenseNumber" defaultValue={profile.licenseNumber ?? ''} /></label>
                  <label>عنوان الجهة<input name="addressText" defaultValue={profile.addressText ?? ''} /></label>
                  <label>هاتف الجهة<input name="contactPhone" defaultValue={profile.contactPhone ?? ''} dir="ltr" /></label>
                  <Button type="submit" disabled={busy}>حفظ بيانات الجهة</Button>
                </form>}
              </>}
              {isPartner && <PartnerIntegrationPanel isPartner={isPartner} />}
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
                  <Button icon="plus" disabled={busy} onClick={async () => { if (await leaveForm()) { setProfileEditing(false); setEditing(undefined); setCreating(!creating); } }}>
                    {creating ? 'إغلاق النموذج' : 'إضافة عرض جديد'}
                  </Button>
                </div>
                <div className="entity-offer-metrics" aria-label="ملخص العروض">
                  <div><span>كل العروض</span><strong>{numberText(totalOffers)}</strong></div>
                  <div><span>منشورة</span><strong>{numberText(offerCounts.published ?? offers.filter((offer) => offer.status === 'published').length)}</strong></div>
                  <div><span>بانتظار المراجعة</span><strong>{numberText(offerCounts.pending_review ?? offers.filter((offer) => offer.status === 'pending_review').length)}</strong></div>
                  <div><span>موقوفة</span><strong>{numberText(offerCounts.paused ?? offers.filter((offer) => offer.status === 'paused').length)}</strong></div>
                </div>
                {offers.length > 0 && (
                  <div className="management-filters entity-offer-toolbar">
                    <div className="entity-offer-chips" role="group" aria-label="تصفية العروض حسب الحالة">
                      {filterChips.map((chip) => (
                        <button key={chip.key} type="button" aria-pressed={offerFilter === chip.key} onClick={() => setOfferFilter(chip.key)}>
                          {chip.label} · <bdi>{numberText(chipCount(chip.key))}</bdi>
                        </button>
                      ))}
                    </div>
                    <SearchField label="بحث في العروض" value={offerQuery} onChange={setOfferQuery} />
                  </div>
                )}
                {creating && (
                  <DialogFrame
                    className="management-dialog management-dialog-wide"
                    title="إضافة عرض أو خدمة"
                    busy={busy}
                    guard={createOfferGuard}
                    onClose={() => setCreating(false)}
                    footer={(
                      <DialogActions>
                        <Button type="submit" form="entity-offer-create-form" disabled={busy}>{busy ? 'جارٍ الحفظ…' : 'حفظ وإرسال العرض'}</Button>
                        <DialogCancel disabled={busy} />
                      </DialogActions>
                    )}
                  >
                    <form
                      id="entity-offer-create-form"
                      onChange={() => createOfferGuard.mark()}
                      onSubmit={(event) => {
                        event.preventDefault();
                        void createOffer(new FormData(event.currentTarget));
                      }}
                    >
                      <p className="entity-form-hint">{profile.autoPublishOffers
                        ? 'سيُنشر العرض مباشرة وفق سياسة فئة شركتك.'
                        : 'سيصل العرض إلى إدارة المنصة للمراجعة قبل نشره.'}</p>
                      <div className="management-fields">
                        <label>عنوان العرض<input name="title" required minLength={2} maxLength={160} /></label>
                        <label>نوع المحتوى<select name="kind"><option value="offer">عرض</option><option value="service">خدمة</option><option value="package">باقة</option></select></label>
                        <label className="wide">التفاصيل<textarea name="description" maxLength={1000} rows={3} /></label>
                        <label>تاريخ بداية العرض<bdi dir="ltr"><input type="datetime-local" name="startsAt" required /></bdi></label>
                        <label>السعر (ر.ي) — اختياري<bdi dir="ltr"><input name="price" type="number" min="0" max="1000000000" step="1" inputMode="numeric" /></bdi><small>أدخل المبلغ عددًا صحيحًا بالوحدة الصغرى للريال (بدون كسور عشرية).</small></label>
                        <label>نسبة الخصم % — اختياري<bdi dir="ltr"><input name="discount" type="number" min="1" max="100" step="1" inputMode="numeric" /></bdi></label>
                      </div>
                      {error && <Notice kind="error">{error}</Notice>}
                    </form>
                  </DialogFrame>
                )}
                {visibleOffers.length ? (
                  <div className="entity-offer-list">
                    {visibleOffers.map((offer) => (
                      <article className="entity-offer" key={offer.offerId}>
                        <div className="entity-offer-main">
                          <div className="entity-offer-title-row">
                            <strong>{offer.title}</strong>
                            <span className={'entity-offer-status status-badge ' + offer.status}>{statusLabel(offerStatuses, offer.status)}</span>
                          </div>
                          <div className="entity-offer-meta">
                            <span>{offerKindLabels[offer.kind]}</span>
                            <span>{formatOfferPrice(offer)}</span>
                            {offer.startsAt && <span>يبدأ: {formatDate(offer.startsAt)}</span>}
                            {offer.endsAt && <span>ينتهي: {formatDate(offer.endsAt)}</span>}
                          </div>
                          {offer.description && <p>{offer.description}</p>}
                          <p className="entity-offer-guidance">{offerStatusHelp[offer.status]}</p>
                        </div>
                        <div className="management-actions entity-offer-actions">
                          {offer.status !== 'rejected' && <Button className="quiet" disabled={busy} onClick={async () => { if (await leaveForm()) { setProfileEditing(false); setCreating(false); setEditing(offer); } }}>تعديل</Button>}
                          {offer.status === 'draft' && <Button className="negative" disabled={busy} onClick={() => void deleteDraft(offer)}>حذف المسودة</Button>}
                          {offer.status === 'published' && <Button className="negative" disabled={busy} onClick={() => void offerAction(offer, 'pause')}>إيقاف مؤقت</Button>}
                          {offer.status === 'paused' && <Button disabled={busy} onClick={() => void offerAction(offer, 'resume')}>طلب إعادة النشر</Button>}
                        </div>
                      </article>
                    ))}
                  </div>
                ) : offers.length ? (
                  <Notice kind="empty">لا توجد عروض مطابقة للبحث أو التصفية.</Notice>
                ) : (
                  <Notice kind="empty">لا توجد عروض حتى الآن. اضغط «إضافة عرض جديد» للبدء.</Notice>
                )}
                {editing && (
                  <DialogFrame
                    className="management-dialog management-dialog-wide"
                    title="تعديل العرض"
                    busy={busy}
                    guard={editOfferGuard}
                    onClose={() => setEditing(undefined)}
                    footer={(
                      <DialogActions>
                        <Button type="submit" form="entity-offer-edit-form" disabled={busy}>حفظ التعديل</Button>
                        <DialogCancel disabled={busy} />
                      </DialogActions>
                    )}
                  >
                    <form id="entity-offer-edit-form" onChange={() => editOfferGuard.mark()} onSubmit={(event) => void updateOffer(event)}>
                      <div className="management-fields">
                        <label>عنوان العرض<input name="title" defaultValue={editing.title} required minLength={2} maxLength={160} /></label>
                        <label>تفاصيل العرض<textarea name="description" defaultValue={editing.description ?? ''} maxLength={1000} /></label>
                      </div>
                      {error && <Notice kind="error">{error}</Notice>}
                    </form>
                  </DialogFrame>
                )}
              </section>
            ) : profile.status === 'approved' ? (
              <Notice kind="empty">حساب الشركة معتمد، لكن وحدة العروض غير مفعّلة لهذه الفئة حالياً. راجع إدارة المنصة لتفعيلها.</Notice>
            ) : null}

            {isPartner && profile.status === 'approved' && <>
              {partnerNotice && <Notice kind="success">{partnerNotice}</Notice>}
              <section id="entity-partner-inbound" className="entity-partner-panel" aria-labelledby="partner-inbound-title">
                <div className="entity-section-heading">
                  <div>
                    <h2 id="partner-inbound-title">صندوق الطلبات الواردة</h2>
                    <p>طلبات التبادل وطلبات العملاء وطلبات العلاج المصرّح بمشاركتها تصل إلى صندوق واحد. مهلة الرد 4 ساعات للطلبات الداخلية و24 ساعة للتبادل.</p>
                  </div>
                  <Button className="quiet" disabled={busy} onClick={() => void loadPartnerInbox(inboxFilter)}>تحديث الصندوق</Button>
                </div>
                <div className="entity-partner-filters">
                  <label>الحالة<select value={inboxFilter} onChange={(event) => setInboxFilter(event.target.value as typeof inboxFilter)}>
                    <option value="pending">قيد الانتظار</option>
                    <option value="accepted">مقبولة</option>
                    <option value="rejected">مرفوضة</option>
                    <option value="expired">منتهية</option>
                    <option value="all">الكل</option>
                  </select></label>
                  <span className="muted">
                    قيد الانتظار: {inbox?.counts.pending ?? 0} · مقبولة: {inbox?.counts.accepted ?? 0} ·
                    مرفوضة: {inbox?.counts.rejected ?? 0} · منتهية: {inbox?.counts.expired ?? 0}
                  </span>
                </div>
                {inbox?.rows.length ? (
                  <div className="partner-list">
                    {inbox.rows.map((row) => (
                      <article className="partner-item" key={row.id}>
                        <div className="partner-item-head">
                          <strong>{row.senderBusinessName || (row.sourceRef ? 'طلب #' + row.sourceRef : row.sourceLabel)}</strong>
                          <span className={'entity-partner-source source-' + row.sourceType}>{row.sourceLabel || partnerSourceLabels[row.sourceType]}</span>
                        </div>
                        <div className="entity-partner-meta">
                          <span>الحالة: {({ pending: 'قيد الانتظار', accepted: 'مقبول', rejected: 'مرفوض', expired: 'منتهي' })[row.status]}</span>
                          <span>تنتهي: {formatDate(row.expiresAt)}</span>
                          {row.returnBadge && <span className="entity-partner-return">{row.returnBadge}</span>}
                        </div>
                        {row.decisionReason && <p className="muted">سبب القرار: {row.decisionReason}</p>}
                        <ul className="partner-items">
                          {row.items.map((item, index) => <li key={index}>{partnerLineText(item)}</li>)}
                        </ul>
                        {row.status === 'pending' && (
                          <div className="management-actions">
                            <Button disabled={busy} onClick={() => { setDecisionError(''); setDecision({ row, action: 'accept' }); }}>قبول الطلب</Button>
                            <Button className="negative" disabled={busy} onClick={() => { setDecisionError(''); setDecision({ row, action: 'reject' }); }}>رفض مع سبب</Button>
                          </div>
                        )}
                      </article>
                    ))}
                  </div>
                ) : (
                  <Notice kind="empty">لا توجد طلبات واردة بهذه الحالة.</Notice>
                )}
              </section>

              <section id="entity-partner-catalog" className="entity-partner-panel" aria-labelledby="partner-catalog-title">
                <div className="entity-section-heading">
                  <div>
                    <h2 id="partner-catalog-title">دليل أسعار الجملة</h2>
                    <p>الأصناف المتاحة بأسعار الجملة فقط؛ لا تظهر أسعار التجزئة أو أرصدة المخزون.</p>
                  </div>
                  <Button className="quiet" disabled={busy} onClick={() => void loadPartnerWorkspace()}>تحديث الدليل</Button>
                </div>
                {partnerCatalog?.items.length ? (
                  <div className="partner-list">
                    {partnerCatalog.items.map((item) => (
                      <div className="partner-item" key={item.productUnitId}>
                        <div className="partner-item-head"><strong>{item.name}</strong><span>{item.amountMinor} {item.currencyCode}</span></div>
                        <small className="muted">{item.sku} · {item.unitName}{item.requiresPrescription ? ' · يتطلب وصفة' : ''}</small>
                      </div>
                    ))}
                  </div>
                ) : <Notice kind="empty">لا توجد أصناف بأسعار جملة فعّالة حالياً.</Notice>}
              </section>

              <section id="entity-partner-purchasing" className="entity-partner-panel" aria-labelledby="partner-purchasing-title">
                <div className="entity-section-heading">
                  <div>
                    <h2 id="partner-purchasing-title">مشترياتي وطلبات التبادل</h2>
                    <p>أنشئ طلب شراء بالجملة من مستودعنا أو طلب تبادل مع صيدلية شريكة معتمدة أخرى.</p>
                  </div>
                  <div className="management-actions">
                    <Button disabled={busy || !partnerCatalog?.items.length} onClick={async () => {
                      if (await leaveForm()) { setPartnerFormError(''); setPartnerForm('purchase'); }
                    }}>طلب شراء بالجملة</Button>
                    <Button className="quiet" disabled={busy || !partnerCatalog?.items.length || !partnerDirectory?.partners.length} onClick={async () => {
                      if (await leaveForm()) { setPartnerFormError(''); setPartnerForm('exchange'); }
                    }}>طلب تبادل مع شريك</Button>
                  </div>
                </div>
                <div className="entity-partner-activity">
                  <div>
                    <h3>طلبات الشراء</h3>
                    {partnerActivity?.purchases.length ? (
                      <div className="partner-list">
                        {partnerActivity.purchases.map((row) => (
                          <div className="partner-item" key={row.id}>
                            <div className="partner-item-head"><strong>طلب #{row.orderNumber}</strong><span>{row.status}</span></div>
                            <small className="muted">{formatDate(row.submittedAt)} · {currencyDisplay(row.currencyCode)}</small>
                          </div>
                        ))}
                      </div>
                    ) : <p className="muted">لا توجد مشتريات مسجلة.</p>}
                  </div>
                  <div>
                    <h3>طلبات التبادل المرسلة</h3>
                    {partnerActivity?.exchanges.length ? (
                      <div className="partner-list">
                        {partnerActivity.exchanges.map((row) => (
                          <div className="partner-item" key={row.id}>
                            <div className="partner-item-head"><strong>{row.targetBusinessName}</strong><span>{row.status}</span></div>
                            <small className="muted">{formatDate(row.createdAt)}{row.decisionReason ? ' · ' + row.decisionReason : ''}</small>
                          </div>
                        ))}
                      </div>
                    ) : <p className="muted">لا توجد طلبات تبادل مرسلة.</p>}
                  </div>
                </div>
              </section>
            </>}
          </>
        )}

        <nav className="entity-mobile-dock" aria-label="التنقل السريع">
          <a href="#entity-overview"><Icon name="dashboard" /><span>الرئيسية</span></a>
          <a href="#entity-profile"><Icon name="building" /><span>بيانات الشركة</span></a>
          {profile?.status === 'approved' && profile.enabledModules.includes('offers') &&
            <a href="#entity-offers"><Icon name="gift" /><span>عروضي</span></a>}
          {isPartner && profile?.status === 'approved' && <>
            <a href="#entity-partner-inbound"><Icon name="orders" /><span>الوارد</span></a>
            <a href="#entity-partner-purchasing"><Icon name="cart" /><span>مشترياتي</span></a>
          </>}
          <button type="button" onClick={openAccount}><Icon name="user" /><span>حسابي</span></button>
        </nav>
      </main>

      {accountOpen && <DialogFrame
        className="entity-account-dialog"
        title="حساب الشركة"
        busy={accountBusy}
        dismissible={accountView === 'menu'}
        guard={accountGuard}
        scrollKey={accountView}
        onClose={closeAccount}
      >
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
            <DialogActions>
              <Button disabled={accountBusy} onClick={() => void confirmLogout()}>{accountBusy ? 'جارٍ تسجيل الخروج…' : 'تأكيد تسجيل الخروج'}</Button>
              <Button className="quiet" disabled={accountBusy} onClick={() => setAccountView('menu')}>رجوع</Button>
            </DialogActions>
          </section>
        )}
        {!accountSuccess && accountView === 'password' && (
          <form className="entity-password-form" onSubmit={(event) => void submitPassword(event)}>
            <label>كلمة المرور الحالية<input type="password" name="currentPassword" required maxLength={1024} autoComplete="current-password" disabled={accountBusy} /></label>
            <label>كلمة المرور الجديدة<input type="password" name="password" required minLength={12} maxLength={1024} autoComplete="new-password" disabled={accountBusy} /></label>
            <label>تأكيد كلمة المرور الجديدة<input type="password" name="confirmPassword" required minLength={12} maxLength={1024} autoComplete="new-password" disabled={accountBusy} /></label>
            <p>استخدم 12 حرفاً على الأقل، ثم سجّل الدخول مجدداً.</p>
            <DialogActions>
              <Button type="submit" disabled={accountBusy}>{accountBusy ? 'جارٍ الحفظ…' : 'حفظ كلمة المرور'}</Button>
              <Button className="quiet" disabled={accountBusy} onClick={async () => { if (await accountGuard.leave()) setAccountView('menu'); }}>إلغاء</Button>
            </DialogActions>
          </form>
        )}
      </DialogFrame>}

      {decision && <DialogFrame
        className="entity-partner-dialog"
        title={decision.action === 'accept' ? 'قبول الطلب الوارد' : 'رفض الطلب الوارد'}
        busy={busy}
        guard={decisionGuard}
        dismissible={!decisionGuard.isDirty()}
        onClose={async () => { if (await decisionGuard.leave()) setDecision(null); }}
      >
        <p className="muted">{decision.row.sourceLabel} · {decision.row.senderBusinessName || decision.row.sourceRef}</p>
        {decision.action === 'reject' && <p className="entity-form-hint">
          يؤدي الرفض مع سبب إلى إعادة الطلب تلقائياً إلى قائمة الصيادلة الداخليين بوسم «حوّل من شريك رفض».
        </p>}
        {decisionError && <Notice kind="error">{decisionError}</Notice>}
        <form className="management-form" onChange={() => decisionGuard.mark()} onSubmit={(event) => void submitDecision(new FormData(event.currentTarget))}>
          {decision.action === 'reject' && <label>
            سبب الرفض (8 إلى 500 حرف)
            <textarea name="reason" required minLength={8} maxLength={500} rows={3} />
          </label>}
          <DialogActions>
            <Button type="submit" className={decision.action === 'reject' ? 'negative' : ''} disabled={busy}>
              {busy ? 'جارٍ الحفظ…' : decision.action === 'accept' ? 'تأكيد القبول' : 'تأكيد الرفض'}
            </Button>
            <Button className="quiet" disabled={busy} onClick={async () => { if (await decisionGuard.leave()) setDecision(null); }}>إلغاء</Button>
          </DialogActions>
        </form>
      </DialogFrame>}

      {partnerForm && <PartnerOrderDialog
        mode={partnerForm}
        catalog={partnerCatalog?.items ?? []}
        partners={partnerDirectory?.partners ?? []}
        busy={busy}
        error={partnerFormError}
        onSubmit={(form) => void submitPartnerForm(form)}
        onClose={async () => { if (await partnerFormGuard.leave()) setPartnerForm(null); }}
      />}
    </div>
  );
}

function PartnerOrderDialog({ mode, catalog, partners, busy, error, onSubmit, onClose }: {
  mode: 'purchase' | 'exchange';
  catalog: z.infer<typeof partnerCatalogSchema>['items'];
  partners: z.infer<typeof partnerDirectorySchema>['partners'];
  busy: boolean;
  error: string;
  onSubmit: (form: FormData) => void;
  onClose: () => Promise<void> | void;
}) {
  const guard = useUnsavedGuard(mode);
  const requestLeave = async () => { if (await guard.leave()) await onClose(); };
  return (
    <DialogFrame
      className="entity-partner-dialog"
      title={mode === 'purchase' ? 'طلب شراء بالجملة' : 'طلب تبادل مع صيدلية شريكة'}
      busy={busy}
      guard={guard}
      dismissible={!guard.isDirty()}
      onClose={requestLeave}
    >
      {error && <Notice kind="error">{error}</Notice>}
      <form className="management-form" onChange={() => guard.mark()} onSubmit={(event) => {
        event.preventDefault();
        onSubmit(new FormData(event.currentTarget));
      }}>
        {mode === 'exchange' && <label>
          الصيدلية الشريكة المستهدفة
          <select name="targetProfileId" required>
            <option value="">اختر الشريك</option>
            {partners.map((partner) => <option key={partner.profileId} value={partner.profileId}>
              {partner.businessName}{partner.areaText ? ' · ' + partner.areaText : ''}
            </option>)}
          </select>
        </label>}
        <fieldset className="entity-partner-lines">
          <legend>اختر الأصناف</legend>
          {catalog.map((item) => (
            <label key={item.productUnitId}>
              <input type="checkbox" name="line" value={item.productId} />
              <span>{item.name} · {item.sku} · {item.amountMinor} {item.currencyCode}</span>
            </label>
          ))}
        </fieldset>
        <DialogActions>
          <Button type="submit" disabled={busy}>{busy ? 'جارٍ الإرسال…' : 'إرسال الطلب'}</Button>
          <Button className="quiet" disabled={busy} onClick={() => void requestLeave()}>إلغاء</Button>
        </DialogActions>
      </form>
    </DialogFrame>
  );
}
