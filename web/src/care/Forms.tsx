import { useState, useEffect, useId, useRef, type ReactNode } from 'react';
import { z } from 'zod';
import { isRecord } from '../lib/errors';
import { formatNumber } from '../lib/formatters';
import { ages, types, valid, inline, retryKey, errorText, type Client, type Orders } from './model';
export function Preview({ file }: { file: Blob }) {
  const [url, set] = useState('');
  useEffect(() => {
    const u = URL.createObjectURL(file);
    set(u);
    return () => URL.revokeObjectURL(u);
  }, [file]);
  if (!url) return null;
  return file.type === 'application/pdf' ? (
    <a href={url} download="document.pdf">
      تنزيل PDF على هذا الجهاز
    </a>
  ) : (
    <a href={url} rel="noopener noreferrer" target="_blank">
      <img src={url} alt="معاينة المرفق الطبي" />
    </a>
  );
}
export function Protected({ call, path }: { call: Client; path: string }) {
  const [media, set] = useState<Blob>(),
    [error, fail] = useState(''),
    [busy, wait] = useState(false);
  return (
    <div>
      <button
        disabled={busy}
        onClick={async () => {
          if (media) return set(undefined);
          wait(true);
          fail('');
          try {
            const media = await call(path, undefined, undefined, true);
            set(media instanceof Blob ? media : undefined);
          } catch (e) {
            fail(errorText(e));
          } finally {
            wait(false);
          }
        }}
      >
        {media ? 'إخفاء المرفق' : 'عرض المرفق المحمي'}
      </button>
      {media && <Preview file={media} />}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
export function Submit({
  children,
  send,
  label,
}: {
  children: ReactNode;
  send: (body: Record<string, string>) => Promise<void>;
  label: string;
}) {
  const [busy, wait] = useState(false),
    [error, fail] = useState('');
  return (
    <form
      autoComplete="off"
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy) return;
        const body = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
        wait(true);
        fail('');
        try {
          await send(body);
        } catch (e) {
          fail(errorText(e));
        } finally {
          wait(false);
        }
      }}
    >
      <fieldset disabled={busy}>
        {children}
        {error && <p role="alert">{error}</p>}
        <button className="primary">{busy ? 'جارٍ الإرسال…' : label}</button>
      </fieldset>
    </form>
  );
}
export function Upload({
  rx = false,
  required = false,
  pick,
}: {
  rx?: boolean;
  required?: boolean;
  pick: (file?: File) => void;
}) {
  const [file, set] = useState<File>();
  const [bad, invalid] = useState(false);
  const id = useId();
  const gallery = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  function clear() {
    if (gallery.current) gallery.current.value = '';
    if (camera.current) camera.current.value = '';
    set(undefined); pick(undefined);
  }
  function selected(input: HTMLInputElement) {
    const next = input.files?.[0];
    if (!next) return;
    if (!valid(next, rx)) { clear(); invalid(true); return; }
    invalid(false); set(next); pick(next);
    // Keep only the active input populated. This also allows changing the source.
    const other = input === gallery.current ? camera.current : gallery.current;
    if (other) other.value = '';
  }
  return (
    <div className="medical-file">
      <strong>المرفق الطبي {required ? '' : '(اختياري)'}</strong>
      <small>{rx ? 'JPG · PNG' : 'JPG · PNG · WebP · PDF'} — حتى 5 ميغابايت</small>
      <div className="medical-file-choices">
        <label className="medical-file-choice" htmlFor={id + '-gallery'}>
          <input className="sr-only" ref={gallery} id={id + '-gallery'} type="file" required={required && !file}
            accept={rx ? 'image/jpeg,image/png' : 'image/jpeg,image/png,image/webp,application/pdf'}
            onChange={event => selected(event.currentTarget)} />
          اختيار صورة {rx ? '' : 'أو PDF '}من الجهاز
        </label>
        <label className="medical-file-choice" htmlFor={id + '-camera'}>
          <input className="sr-only" ref={camera} id={id + '-camera'} type="file"
            accept="image/*" capture="environment" onChange={event => selected(event.currentTarget)} />
          التقاط صورة بالكاميرا
        </label>
      </div>
      {bad && <p role="alert">تحقق من نوع المرفق وحجمه.</p>}
      {required && !file && <small>المرفق مطلوب لإرسال هذا الطلب.</small>}
      {file && <div><small dir="auto">{file.name} · {formatNumber(file.size / 1048576, { maximumFractionDigits: 2 })} ميغابايت</small>
        {file.type !== 'application/pdf' && <Preview file={file} />}
        <button type="button" onClick={() => { clear(); invalid(false); }}>إزالة الملف</button>
      </div>}
    </div>
  );
}
export function Intake({
  rx,
  orders,
  call,
  path,
  done,
}: {
  rx: boolean;
  orders: Orders;
  call: Client;
  path: string;
  done: (id: string) => void;
}) {
  const [type, change] = useState('medicine_name'),
    [file, pick] = useState<File>(),
    [key] = useState(retryKey);
  const initial = orders.find((o) => encodeURIComponent(o.id) === location.hash.split('/')[1]);
  return (
    <div className="care-panel">
      <h2>{rx ? 'رفع وصفة طبية' : 'طلب علاج جديد'}</h2>
      <p>شارك بياناتك فقط أو احصل على إذن صاحبها. المرفقات خاصة وليست للنشر.</p>
      <Submit
        label={rx ? 'إرسال الوصفة للمراجعة' : 'إرسال الطلب للصيدلية'}
        send={async (body) => {
          if (rx) {
            if (!file) return;
            const payload = await call(
              path + (body.order ? '?orderId=' + encodeURIComponent(body.order) : ''),
              file,
              key(body.order ?? '', file),
            );
            const result = isRecord(payload) ? payload : {};
            const created = isRecord(result.prescription) ? result.prescription : {};
            done(z.string().min(1).parse(created.id));
          } else {
            if (!body.ageGroup) delete body.ageGroup;
            const token = key(JSON.stringify(body), file);
            if (file) body.attachmentBase64 = await inline(file);
            const payload = await call(path, body, token);
            const result = isRecord(payload) ? payload : {};
            const created = isRecord(result.request) ? result.request : {};
            done(z.string().min(1).parse(created.id));
          }
        }}
      >
        {rx ? (
          <label>
            ربط بطلب شراء
            <select name="order" defaultValue={initial?.id ?? ''}>
              <option value="">بدون ربط</option>
              {orders.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.orderNumber} · {o.branchName}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <>
            <label>
              نوع الطلب
              <select name="requestType" value={type} onChange={(e) => change(e.target.value)}>
                {Object.entries(types).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
            {type === 'medicine_name' && (
              <>
                <label>
                  اسم الدواء
                  <input name="medicineName" required maxLength={160} />
                </label>
                <label>
                  التركيز والكمية المطلوبة
                  <input name="dosageQuantity" maxLength={80} />
                </label>
              </>
            )}
            {type === 'symptom_consultation' && (
              <>
                <p>
                  الاستشارة لا تغني عن الطبيب. عند ضيق التنفس أو ألم الصدر أو الأعراض الشديدة توجّه للطوارئ
                  فورًا.
                </p>
                <label>
                  وصف الأعراض
                  <textarea required minLength={5} maxLength={1200} name="symptomsDescription" />
                </label>
                <label>
                  مدة الأعراض
                  <input name="symptomDuration" maxLength={80} />
                </label>
                <label>
                  الفئة العمرية
                  <select name="ageGroup">
                    <option value="">غير محددة</option>
                    {Object.entries(ages).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  الحساسية
                  <input name="allergies" maxLength={300} />
                </label>
                <label>
                  الأمراض المزمنة
                  <input name="chronicConditions" maxLength={300} />
                </label>
              </>
            )}
            <label>
              ملاحظات للصيدلي
              <textarea name="patientNote" maxLength={600} />
            </label>
          </>
        )}
        <Upload rx={rx} required={rx || type === 'prescription_image'} pick={pick} />
      </Submit>
    </div>
  );
}
