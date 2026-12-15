import { useEffect, useState } from 'react';
import { z } from 'zod';
import { api } from '../dashboard';
import { authPath, sessionUser } from '../lib/session';
import { Button, Notice } from '../ui/controls';
import { offerList, problem, type Offer } from './model';

const profileSchema = z.object({ businessName: z.string(), categoryName: z.string(), status: z.string() });
type Profile = z.infer<typeof profileSchema>;
export function EntityPortal() {
  const [profile, setProfile] = useState<Profile>();
  const [offers, setOffers] = useState<Offer[]>([]);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  async function load() {
    setError('');
    try {
      const user = await sessionUser(api);
      if (!user) { location.replace(authPath('/app/login', '/app/entity')); return; }
      const [profileResult, offersResult]: [unknown, unknown] = await Promise.all([api.request('/entity/profile'), api.request('/entity/offers?limit=100')]);
      const profileEnvelope = z.object({ profile: profileSchema }).parse(profileResult);
      setProfile(profileEnvelope.profile);
      setOffers(offerList.parse(offersResult).offers);
    } catch (cause) { setError(problem(cause)); }
  }
  useEffect(() => { void load(); }, []);
  async function createOffer(form: FormData) {
    const title = String(form.get('title') ?? '').trim();
    const description = String(form.get('description') ?? '').trim();
    const startsAt = String(form.get('startsAt') ?? '');
    const price = String(form.get('price') ?? '').trim();
    const discount = String(form.get('discount') ?? '').trim();
    if (title.length < 2 || !startsAt || (!price && !discount)) { setError('أدخل العنوان والتاريخ والسعر أو نسبة الخصم.'); return; }
    if (price && !/^\\d{1,12}(?:\\.\\d{1,2})?$/.test(price)) { setError('تحقق من السعر المدخل.'); return; }
    const discountValue = discount ? Number(discount) : null;
    if (discountValue !== null && (!Number.isInteger(discountValue) || discountValue < 1 || discountValue > 100)) { setError('أدخل خصمًا بين 1 و100٪.'); return; }
    const [whole = '0', fraction = ''] = price.split('.');
    const priceMinor = price ? (BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0') || '0')).toString() : null;
    setBusy(true); setError('');
    try {
      await api.request('/entity/offers', { method: 'POST', body: { title, description, kind: String(form.get('kind') ?? 'offer'), startsAt: new Date(startsAt).toISOString(), endsAt: null, priceMinor, discountPercent: discountValue, currencyCode: 'YER', targetCategories: [] } });
      setCreating(false); setNotice('تم إرسال العرض للمراجعة.'); await load();
    } catch (cause) { setError(problem(cause)); }
    finally { setBusy(false); }
  }
  async function offerAction(offer: Offer, action: 'pause' | 'resume') {
    setBusy(true); setError('');
    try {
      await api.request('/entity/offers/' + encodeURIComponent(offer.offerId) + '/status', { method: 'PATCH', body: { action } });
      setNotice('تم تحديث العرض.'); await load();
    } catch (cause) { setError(problem(cause)); }
    finally { setBusy(false); }
  }
  return <main className="entity-portal">
    <header className="management-heading"><div><span>{profile?.categoryName ?? 'بوابة الجهة'}</span><h1>{profile?.businessName ?? 'بوابة الجهة'}</h1><p>إدارة ملف الجهة وعروضها المنشورة.</p></div><Button icon="refresh" onClick={() => void load()}>تحديث</Button></header>
    {error && <Notice kind="error">{error}</Notice>}{notice && <Notice kind="success">{notice}</Notice>}
    {profile?.status !== 'approved' && profile && <Notice kind="empty">حالة الحساب: {profile.status} · لا تتاح إدارة العروض قبل اعتماد الحساب.</Notice>}
    {profile?.status === 'approved' && <Button icon="plus" onClick={() => setCreating((value) => !value)}>إضافة عرض</Button>}
    {creating && <form className="management-form" onSubmit={(event) => { event.preventDefault(); void createOffer(new FormData(event.currentTarget)); }}><h2>عرض جديد</h2><div className="management-fields"><label>عنوان العرض<input name="title" required minLength={2} maxLength={160} /></label><label>النوع<select name="kind"><option value="offer">عرض</option><option value="service">خدمة</option><option value="package">باقة</option></select></label><label className="wide">التفاصيل<textarea name="description" maxLength={1000} rows={3} /></label><label>يبدأ في<input type="datetime-local" name="startsAt" required /></label><label>السعر (ريال، اختياري)<input name="price" type="number" min="0.01" step="0.01" inputMode="decimal" /></label><label>نسبة الخصم (اختياري)<input name="discount" type="number" min="1" max="100" step="1" inputMode="numeric" /></label></div><div className="management-actions"><Button type="submit" disabled={busy}>{busy ? 'جارٍ الإرسال…' : 'إرسال للمراجعة'}</Button><Button className="quiet" onClick={() => setCreating(false)}>إلغاء</Button></div></form>}
    <section className="entity-offer-list">{offers.map((offer) => <article className="entity-offer" key={offer.offerId}><div><strong>{offer.title}</strong><span>{offer.status}</span>{offer.description && <p>{offer.description}</p>}</div><div className="management-actions">{offer.status === 'published' && <Button className="quiet" disabled={busy} onClick={() => void offerAction(offer, 'pause')}>إيقاف مؤقت</Button>}{offer.status === 'paused' && <Button disabled={busy} onClick={() => void offerAction(offer, 'resume')}>طلب إعادة النشر</Button>}</div></article>)}{offers.length === 0 && <Notice kind="empty">لا توجد عروض حتى الآن.</Notice>}</section>
  </main>;
}
