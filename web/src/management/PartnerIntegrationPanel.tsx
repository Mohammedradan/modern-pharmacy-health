import { useEffect, useState, type FormEvent } from 'react';
import { z } from 'zod';
import { Button, Notice } from '../ui/controls';
import { DialogActions, DialogFrame } from '../ui/dialog';
import { useUnsavedChanges, useUnsavedGuard } from '../ui/unsaved';
import { api } from '../dashboard';
import { problem } from './model';

const SCOPE_OPTIONS = [
  { code: 'inbound:read', label: 'قراءة الطلبات الواردة' },
  { code: 'inbound:decide', label: 'البت في الطلبات الواردة' },
  { code: 'catalog:read', label: 'قراءة كتالوج الجملة' },
] as const;

const keySchema = z.object({
  id: z.string(), label: z.string(), keyPrefix: z.string(),
  scopes: z.array(z.string()), allowedIps: z.array(z.string()).nullable().optional(),
  revokedAt: z.string().nullable(), lastUsedAt: z.string().nullable(), createdAt: z.string(),
});
const createdKeySchema = z.object({ plaintext: z.string(), key: keySchema });
const deliverySchema = z.object({
  id: z.string(), eventType: z.string(), status: z.string(), attemptCount: z.number(),
  lastHttpStatus: z.number().nullable(), lastError: z.string().nullable(),
  nextRetryAt: z.string().nullable(), createdAt: z.string(), deliveredAt: z.string().nullable(),
});
const webhookSchema = z.object({
  id: z.string(), url: z.string(), events: z.array(z.string()), isActive: z.boolean(),
  updatedAt: z.string().optional(),
});
const webhookStatusSchema = z.object({ webhook: webhookSchema.nullable(), deliveries: z.array(deliverySchema) });

type ApiKey = z.infer<typeof keySchema>;
type CreatedKey = z.infer<typeof createdKeySchema>;
type WebhookState = z.infer<typeof webhookStatusSchema>;

const eventLabels: Record<string, string> = {
  'inbound.requested': 'طلب وارد جديد',
  'inbound.expired': 'انتهاء مهلة طلب',
};
const deliveryLabels: Record<string, string> = {
  pending: 'قيد الانتظار / إعادة المحاولة',
  delivered: 'تم التسليم',
  failed: 'فشل بعد المحاولات المحدودة',
};

export function PartnerIntegrationPanel({ isPartner }: { isPartner: boolean }) {
  const [keys, setKeys] = useState<ApiKey[]>([]);
  const [webhook, setWebhook] = useState<WebhookState>({ webhook: null, deliveries: [] });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [keyLabel, setKeyLabel] = useState('');
  const [keyScopes, setKeyScopes] = useState<string[]>(['inbound:read']);
  const [keyIps, setKeyIps] = useState('');
  const [url, setUrl] = useState('');
  const [events, setEvents] = useState<string[]>(['inbound.requested', 'inbound.expired']);
  const [active, setActive] = useState(true);
  const [keyDialog, setKeyDialog] = useState<CreatedKey | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => { void load(); }, [isPartner]);
  const secretGuard = useUnsavedGuard(keyDialog?.plaintext ?? null);
  useUnsavedChanges(keyDialog !== null, {
    message: 'إغلاق هذه النافذة قبل حفظ السر يعني فقدانه نهائياً. هل أنت متأكد؟',
    title: 'تأكيد فقدان السر', confirmLabel: 'إغلاق دون حفظ', cancelLabel: 'البقاء في النافذة',
  });

  async function load() {
    if (!isPartner) return;
    setLoading(true);
    setError('');
    try {
      const [keysRaw, webhookRaw] = await Promise.all([
        api.request('/partner/api-keys'), api.request('/partner/webhook'),
      ]);
      setKeys(z.object({ keys: z.array(keySchema) }).parse(keysRaw).keys);
      const state = webhookStatusSchema.parse(webhookRaw);
      setWebhook(state);
      if (state.webhook) {
        setUrl(state.webhook.url);
        setEvents(state.webhook.events);
        setActive(state.webhook.isActive);
      }
    } catch (cause) { setError(problem(cause)); }
    finally { setLoading(false); }
  }

  function toggle(list: string[], setList: (next: string[]) => void, code: string) {
    setList(list.includes(code) ? list.filter(item => item !== code) : [...list, code]);
  }

  async function createKey(event: FormEvent) {
    event.preventDefault();
    setBusy(true); setError(''); setNotice('');
    try {
      const ips = keyIps.split(',').map(s => s.trim()).filter(Boolean);
      const raw = await api.request('/partner/api-keys', {
        method: 'POST', body: { label: keyLabel, scopes: keyScopes, allowedIps: ips.length ? ips : null },
      });
      const created = createdKeySchema.parse(raw);
      setKeyDialog(created);
      setKeyLabel(''); setKeyIps(''); setKeyScopes(['inbound:read']);
      await load();
    } catch (cause) { setError(problem(cause)); }
    finally { setBusy(false); }
  }

  async function revokeKey(id: string) {
    setBusy(true); setError(''); setNotice('');
    try {
      await api.request(`/partner/api-keys/${encodeURIComponent(id)}/revoke`, { method: 'POST' });
      setNotice('تم إبطال المفتاح فوراً دون التأثير على جلسات بوابة الشريك.');
      await load();
    } catch (cause) { setError(problem(cause)); }
    finally { setBusy(false); }
  }

  async function saveWebhook(event: FormEvent) {
    event.preventDefault();
    if (!events.length) { setError('اختر حدثاً واحداً على الأقل.'); return; }
    setBusy(true); setError(''); setNotice('');
    try {
      const raw = await api.request('/partner/webhook', {
        method: 'PATCH', body: { url, events, isActive: active },
      });
      const saved = z.object({ plaintextSecret: z.string() }).parse(raw);
      setNotice('تم حفظ رابط Webhook. سر التوقيع الجديد يُعرض مرة واحدة فقط، وبقية الأسرار القديمة لم تعد صالحة.');
      setKeyDialog({ plaintext: saved.plaintextSecret, key: null as unknown as ApiKey });
      await load();
    } catch (cause) { setError(problem(cause)); }
    finally { setBusy(false); }
  }

  if (!isPartner) return null;
  return (
    <section id="entity-partner-integration" className="entity-partner-panel" aria-labelledby="partner-integration-title">
      <div className="entity-section-heading">
        <div>
          <h2 id="partner-integration-title">ملفي والتوثيق</h2>
          <p>مفاتيح واجهة مخصصة لحسابك فقط، وإشعارات Webhook موقّعة لأحداث الطلبات الواردة.</p>
        </div>
        <Button className="quiet" disabled={loading} onClick={() => void load()}>تحديث</Button>
      </div>
      {error && <Notice kind="error">{error}</Notice>}
      {notice && <Notice kind="success">{notice}</Notice>}

      <h3>مفاتيح API</h3>
      <p className="entity-integration-hint">يُعرض المفتاح الكامل مرة واحدة عند الإنشاء فقط؛ لا يمكن استرجاعه لاحقاً. الإبطال فوري ولا يوقف جلسات البوابة.</p>
      <ul className="entity-integration-list">
        {keys.length === 0 && <li>لا توجد مفاتيح بعد.</li>}
        {keys.map(item => (
          <li key={item.id}>
            <div><strong>{item.label}</strong> <code dir="ltr">{item.keyPrefix}…</code></div>
            <div className="entity-integration-meta">
              <span>الصلاحيات: {item.scopes.join(' · ')}</span>
              <span>آخر استخدام: {item.lastUsedAt ?? 'لم يُستخدم'}</span>
              <span>الحالة: {item.revokedAt ? 'مبطل' : 'نشط'}</span>
            </div>
            {!item.revokedAt && <Button className="quiet danger" disabled={busy} onClick={() => void revokeKey(item.id)}>إبطال المفتاح</Button>}
          </li>
        ))}
      </ul>
      <form className="management-form entity-integration-form" onSubmit={event => void createKey(event)}>
        <label>اسم المفتاح<input name="label" required minLength={2} maxLength={80} value={keyLabel} onChange={e => setKeyLabel(e.target.value)} /></label>
        <fieldset className="entity-integration-choices">
          <legend>الصلاحيات</legend>
          {SCOPE_OPTIONS.map(option => (
            <label key={option.code}><input type="checkbox" checked={keyScopes.includes(option.code)}
              onChange={() => toggle(keyScopes, setKeyScopes, option.code)} /> {option.label} <code dir="ltr">{option.code}</code></label>
          ))}
        </fieldset>
        <label>عناوين IP المسموحة (اختياري، مفصولة بفاصلة)<input name="allowedIps" value={keyIps} onChange={e => setKeyIps(e.target.value)} dir="ltr" /></label>
        <Button type="submit" disabled={busy || !keyScopes.length}>إنشاء مفتاح جديد</Button>
      </form>

      <h3>إشعارات Webhook</h3>
      <form className="management-form entity-integration-form" onSubmit={event => void saveWebhook(event)}>
        <label>رابط HTTPS عام<input name="url" type="url" required value={url} onChange={e => setUrl(e.target.value)} dir="ltr" placeholder="https://partner.example.com/hooks" /></label>
        <fieldset className="entity-integration-choices">
          <legend>الأحداث</legend>
          {Object.entries(eventLabels).map(([code, label]) => (
            <label key={code}><input type="checkbox" checked={events.includes(code)}
              onChange={() => toggle(events, setEvents, code)} /> {label} <code dir="ltr">{code}</code></label>
          ))}
        </fieldset>
        <label><input type="checkbox" checked={active} onChange={e => setActive(e.target.checked)} /> تفعيل الإرسال</label>
        <Button type="submit" disabled={busy}>حفظ إعدادات Webhook وتوليد سر توقيع جديد</Button>
      </form>
      <ul className="entity-integration-list">
        {webhook.deliveries.length === 0 && <li>لا توجد محاولات تسليم بعد.</li>}
        {webhook.deliveries.map(delivery => (
          <li key={delivery.id}>
            <div><strong>{eventLabels[delivery.eventType] ?? delivery.eventType}</strong> · {deliveryLabels[delivery.status] ?? delivery.status}</div>
            <div className="entity-integration-meta">
              <span>المحاولات: {delivery.attemptCount}</span>
              <span>استجابة HTTP: {delivery.lastHttpStatus ?? '—'}</span>
              {delivery.lastError && <span>آخر خطأ: {delivery.lastError}</span>}
              {delivery.nextRetryAt && <span>إعادة المحاولة: {delivery.nextRetryAt}</span>}
            </div>
          </li>
        ))}
      </ul>

      {keyDialog && <DialogFrame
        className="entity-integration-secret-dialog"
        title="انسخ السر الآن — لن يظهر مرة أخرى"
        dismissible={false}
        guard={secretGuard}
        onClose={() => { setKeyDialog(null); setCopied(false); }}
      >
        <Notice kind="error">احفظ هذا السر في مكان آمن الآن. لن يُعرض مجدداً بعد إغلاق هذه النافذة، وينبغي ألا يُشارك مع أي طرف غير مصرّح له.</Notice>
        <code className="entity-integration-secret" dir="ltr">{keyDialog.plaintext}</code>
        <DialogActions>
          <Button onClick={async () => {
            try { await navigator.clipboard.writeText(keyDialog.plaintext); setCopied(true); }
            catch { setCopied(false); }
          }}>{copied ? 'تم النسخ' : 'نسخ السر'}</Button>
          <Button className="quiet" onClick={() => { setKeyDialog(null); setCopied(false); }}>أغلقتُ الحفظ، إغلاق النافذة</Button>
        </DialogActions>
      </DialogFrame>}
    </section>
  );
}
