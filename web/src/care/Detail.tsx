import { useState, useEffect } from 'react';
import { money } from '../store/model';
import { types, ages, statuses, date, messages, inline, errorText, type Client, type Entry } from './model';
import { Protected, Submit, Upload } from './Forms';
import { Button } from '../ui/controls';
import { printFilename, TreatmentQuote, usePrintJob } from '../print';
function Conversation({
  call,
  path,
  editable,
  done,
}: {
  call: Client;
  path: string;
  editable: boolean;
  done: () => void;
}) {
  const [log, set] = useState<ReturnType<typeof messages.parse>['messages']>(),
    [error, fail] = useState(''),
    [file, pick] = useState<File>();
  useEffect(() => {
    let live = true;
    let timer: number | undefined;
    let inFlight = false;
    let initialized = false;
    let cursor: string | undefined;
    set(undefined);
    fail('');

    const stop = () => {
      if (timer !== undefined) {
        window.clearInterval(timer);
        timer = undefined;
      }
    };
    const poll = async () => {
      if (!live || document.hidden || inFlight) return;
      inFlight = true;
      try {
        let after = initialized ? cursor : undefined;
        const incoming: ReturnType<typeof messages.parse>['messages'] = [];
        while (live && !document.hidden) {
          const batch = messages.parse(
            await call(path + (after ? '?after_id=' + encodeURIComponent(after) : '')),
          ).messages;
          incoming.push(...batch);
          if (batch.length < 200) break;
          after = batch.at(-1)?.id;
        }
        if (!live) return;
        if (!initialized) set(incoming);
        else if (incoming.length) set((current) => [...(current ?? []), ...incoming]);
        if (incoming.length) cursor = incoming.at(-1)!.id;
        initialized = true;
        fail('');
      } catch (e) {
        if (live) fail(errorText(e));
      } finally {
        inFlight = false;
      }
    };
    const start = () => {
      if (!live || document.hidden || timer !== undefined) return;
      void poll();
      timer = window.setInterval(() => void poll(), 10000);
    };
    const visibility = () => {
      if (document.hidden) stop();
      else start();
    };
    start();
    document.addEventListener('visibilitychange', visibility);
    return () => {
      live = false;
      stop();
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [path, call]);
  return (
    <>
      <h3>المحادثة الخاصة</h3>
      {error && <p role="alert">{error}</p>}
      {!log ? (
        'جارٍ التحميل…'
      ) : (
        log.map((m) => (
          <div className="care-message" key={m.id}>
            <small>
              {{ patient: 'العميل', pharmacist: 'الصيدلية', system: 'النظام' }[m.senderRole]} ·{' '}
              {date(m.createdAt)}
            </small>
            <p>{m.body}</p>
            {m.attachment && (
              <Protected path={path + '/' + encodeURIComponent(m.id) + '/attachment'} call={call} />
            )}
          </div>
        ))
      )}
      {editable && log && (
        <Submit
          label="إرسال الرسالة"
          send={async (data) => {
            if (file) data.attachmentBase64 = await inline(file);
            await call(path, data);
            done();
          }}
        >
          <label>
            رسالتك
            <textarea name="body" required={!file} maxLength={2000} />
          </label>
          <Upload pick={pick} />
        </Submit>
      )}
    </>
  );
}
type Props = { item: Entry; staff: boolean; can: boolean; path: string; call: Client; done: () => void };
const events: Record<string, string> = {
  submitted: 'الإرسال',
  review_started: 'بدء المراجعة',
  approved: 'الموافقة',
  rejected: 'الرفض',
};
export function Detail({ item: r, staff, can, path, call, done }: Props) {
  const [decision, set] = useState('');
  const quotePrint = usePrintJob();
  async function act(action: string, data = {}) {
    await call(path + '/' + action, data);
    done();
  }
  const active = !['cancelled', 'rejected', 'converted_to_order', 'approved'].includes(r.status);
  if ('submittedAt' in r)
    return (
      <>
        <h2>
          {r.customer?.name || 'الوصفة الطبية'} · {statuses[r.status]}
        </h2>
        <small>{date(r.submittedAt)}</small>
        {r.order && (
          <>
            <strong>{r.order.orderNumber}</strong>
            {r.order.lines.map((l, i) => (
              <p key={i}>
                {l.name} ·{' '}
                <bdi>
                  {l.quantityNumerator}/{l.quantityDenominator}
                </bdi>{' '}
                {l.requiresPrescription && '· يتطلب وصفة'}
              </p>
            ))}
          </>
        )}
        <Protected call={call} path={path + '/image'} />
        {r.reviewedAt && <p>تاريخ القرار: {date(r.reviewedAt)}</p>}
        {r.history?.map((h, i) => (
          <p key={i}>
            {events[h.eventType] || h.eventType} · {h.actorName} · {date(h.occurredAt)} {h.note}
          </p>
        ))}
        {staff &&
          active &&
          (!can ? (
            <small>القرار لصيدلي مخوّل في هذا الفرع فقط.</small>
          ) : r.status === 'pending_review' ? (
            <Submit label="بدء المراجعة" send={() => act('review/start')}>
              {null}
            </Submit>
          ) : (
            <Submit
              label="تسجيل القرار النهائي"
              send={(body) => act('review/decision', { ...body, note: body.note?.trim() || null })}
            >
              <label>
                نتيجة المراجعة
                <select name="decision" required value={decision} onChange={(e) => set(e.target.value)}>
                  <option value="">اختر القرار</option>
                  <option value="approved">الموافقة</option>
                  <option value="rejected">الرفض</option>
                </select>
              </label>
              <label>
                ملاحظة داخلية {decision === 'rejected' ? '· اكتب سبب الرفض (8 أحرف على الأقل)' : ''}
                <textarea
                  name="note"
                  maxLength={1000}
                  required={decision === 'rejected'}
                  minLength={decision === 'rejected' ? 8 : undefined}
                />
              </label>
            </Submit>
          ))}{' '}
      </>
    );
  return (
    <>
      <h2>
        {types[r.requestType]} · {statuses[r.status]}
      </h2>
      <small>
        {r.customer?.name ?? r.branchName} · {date(r.createdAt)}
      </small>
      <Button
        className="quiet"
        icon="print"
        onClick={() =>
          quotePrint.print(printFilename('تسعيرة-علاج', r.customer?.name ?? r.branchName, r.id))
        }
      >
        طباعة ملخص التسعيرة
      </Button>
      <TreatmentQuote
        ref={quotePrint.ref}
        identity={{ branchName: r.branchName ?? '' }}
        title={types[r.requestType]}
        status={statuses[r.status] ?? r.status}
        date={date(r.createdAt)}
        customer={r.customer?.name ?? r.customerName ?? undefined}
        medicine={r.medicineName}
        dosageQuantity={r.dosageQuantity}
        symptoms={r.symptomsDescription}
        duration={r.symptomDuration}
        age={r.ageGroup ? ages[r.ageGroup] : undefined}
        allergies={r.allergies}
        chronic={r.chronicConditions}
        patientNote={r.patientNote}
        usage={r.usageInstructions}
        lines={r.items?.map((item) => ({
          name: item.name,
          quantity: `${item.quantityNumerator}/${item.quantityDenominator}`,
          alternative: item.isAlternative,
          prescription: item.requiresPrescription,
          dosage: item.dosageNote,
          lineTotal: item.lineTotalMinor,
          scale: item.scale,
        }))}
        total={r.quotedTotalMinor}
        currency={r.currencyCode}
      />
      {Object.entries({
        الدواء: r.medicineName,
        الكمية: r.dosageQuantity,
        الأعراض: r.symptomsDescription,
        المدة: r.symptomDuration,
        العمر: r.ageGroup && ages[r.ageGroup],
        الحساسية: r.allergies,
        'الأمراض المزمنة': r.chronicConditions,
        'ملاحظات العميل': r.patientNote,
        'رد الصيدلي': r.pharmacistNotes,
        'تعليمات الاستخدام': r.usageInstructions,
        'سبب الرفض': r.rejectionReason,
      }).map(
        ([k, v]) =>
          v && (
            <p key={k}>
              <b>{k}: </b>
              {v}
            </p>
          ),
      )}
      {r.attachment && <Protected call={call} path={path + '/attachment'} />}
      {r.items?.length && r.currencyCode && r.quotedTotalMinor ? (
        <div className="care-message">
          <strong>تسعيرة الأصناف · النسخة {r.quoteVersion}</strong>
          {r.items.map((l, i) => (
            <p key={i}>
              {l.name} {l.isAlternative && ' (بديل)'} {l.requiresPrescription && ' · بوصفة'} ·{' '}
              <bdi>
                {l.quantityNumerator}/{l.quantityDenominator}
              </bdi>{' '}
              · {money(l.lineTotalMinor, l.scale, r.currencyCode!)} {l.dosageNote}
            </p>
          ))}
          <b>{money(r.quotedTotalMinor, r.items[0]?.scale ?? 0, r.currencyCode)}</b> قبل الرسوم والضريبة
        </div>
      ) : null}
      {staff && can && active && (
        <>
          {r.status === 'submitted' && (
            <Submit label="استلام الطلب" send={() => act('review')}>
              {null}
            </Submit>
          )}
          <Submit label="إرسال طلب توضيح" send={(d) => act('request-info', d)}>
            <label>
              التفاصيل الناقصة
              <textarea name="message" required maxLength={2000} />
            </label>
          </Submit>
        </>
      )}
      {!staff && r.orderId && <a href="/app/store#orders">عرض طلبات الشراء</a>}
      <Conversation call={call} path={path + '/messages'} editable={active && can} done={done} />
      {active && can && (
        <details>
          <summary>{staff ? 'رفض الطلب' : 'إلغاء الطلب'}</summary>
          <Submit
            label={staff ? 'تأكيد الرفض' : 'تأكيد الإلغاء'}
            send={(d) => act(staff ? 'reject' : 'cancel', d)}
          >
            <label>
              السبب
              <textarea
                name="reason"
                required={staff}
                minLength={staff ? 8 : undefined}
                maxLength={staff ? 1000 : 300}
              />
            </label>
          </Submit>
        </details>
      )}
    </>
  );
}
