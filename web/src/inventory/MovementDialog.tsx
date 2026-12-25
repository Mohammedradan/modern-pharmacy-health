import { useId, useState } from 'react';
import { Button, Notice } from '../ui/controls';
import { DialogActions, DialogCancel, DialogFrame } from '../ui/dialog';
import { writer } from '../command';
import { isApiError, isRecord } from '../lib/errors';
import { type Stock, type Draft, type Operation, fmt, message, prepare } from './model';

const titles = {
  transfer: 'تحويل بين المواقع',
  gain: 'تسوية زيادة',
  loss: 'تسوية نقص',
  block: 'حظر الدفعة',
  unblock: 'رفع حظر الدفعة',
};
export type Action = { op: Operation; batchId?: string; locationId?: string };
type Props = {
  data: Stock;
  branchName: string;
  action: Action;
  close: () => void;
  refresh: (notice: string) => void;
};
export function MovementDialog({ data, branchName, action, close, refresh }: Props) {
  const [draft, setDraft] = useState<Draft>({
    batchId: '',
    locationId: '',
    destination: '',
    reason: '',
    quantity: '',
    ...action,
  });
  const [review, setReview] = useState<ReturnType<typeof prepare>>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [write] = useState(() => writer(data.branchId));
  const { op, batchId, locationId } = draft;
  const status = op === 'block' || op === 'unblock';
  const transfer = op === 'transfer';
  const batch = data.batches.find((b) => b.id === batchId);
  const source = data.balances.find((b) => b.location_id === locationId && b.batch_id === batchId);
  function update(fields: Partial<Draft>) {
    setError('');
    setDraft({ ...draft, ...fields });
  }
  function dismiss() {
    if (uncertain) refresh('');
    else close();
  }
  async function confirm() {
    if (!review || busy) return;
    setBusy(true);
    setError('');
    try {
      const payload = await write(review.change);
      const envelope = isRecord(payload) ? payload : {};
      const record = status ? envelope.batch : envelope.movement;
      const result = isRecord(record) ? record : undefined;
      if (!result?.id) throw new Error('تعذّر تأكيد النتيجة. راجع السجل قبل تكرار العملية.');
      refresh(status ? 'تم تحديث حالة الدفعة.' : 'تم تسجيل الحركة بنجاح.');
    } catch (e) {
      setUncertain(!isApiError(e) || !e.status || e.status >= 500 || e.code === 'BRANCH_CHANGED');
      setError(message(e));
      setBusy(false);
    }
  }
  const formId = useId();
  // The action row lives in the dialog frame footer, never inside the body, so
  // it stays visible while the fields scroll and the submit button is attached
  // to the form by id (the reference pattern from books/Dialogs.tsx).
  const footer = (
    <DialogActions>
      {review ? (
        <>
          <Button className={op === 'block' ? 'negative' : ''} disabled={busy} onClick={confirm}>
            {busy ? 'جارٍ التنفيذ…' : uncertain ? 'إعادة نفس الطلب' : 'تأكيد التنفيذ'}
          </Button>
          <Button
            className="quiet"
            disabled={busy}
            onClick={() => {
              if (uncertain) dismiss();
              else {
                setError('');
                setReview(undefined);
              }
            }}
          >
            {uncertain ? 'تحديث السجل' : 'تعديل'}
          </Button>
        </>
      ) : (
        <>
          <Button icon="eye" type="submit" form={formId}>
            مراجعة العملية
          </Button>
          <DialogCancel />
        </>
      )}
    </DialogActions>
  );
  return (
    <DialogFrame
      className="stock-dialog"
      title={titles[op]}
      icon={transfer ? 'branches' : status ? 'lock' : 'clipboard'}
      busy={busy}
      resetKey={uncertain}
      scrollKey={review}
      footer={footer}
      onClose={dismiss}
    >
      <small>{branchName}</small>
      {review ? (
        <div className="stock-review">
          <h3>مراجعة قبل التأكيد</h3>
          {review.review.map((line, i) => (
            <p key={i}>{line}</p>
          ))}
          {!status && <small>الأرصدة المتوقعة حسب آخر تحديث. يتحقق الخادم من الرصيد عند التنفيذ.</small>}
          {error && <Notice kind="error">{error}</Notice>}
        </div>
      ) : (
        <form
          id={formId}
          onSubmit={(e) => {
            e.preventDefault();
            try {
              setReview(prepare(data, draft));
              setError('');
            } catch (err) {
              setError(message(err));
            }
          }}
        >
          {status ? (
            <p>
              {batch?.product_name} · {batch?.batch_number ?? batch?.sku}
            </p>
          ) : (
            <>
              {!transfer && (
                <label>
                  نوع التسوية
                  <select
                    value={op}
                    onChange={(e) => update({ op: e.target.value === 'loss' ? 'loss' : 'gain' })}
                  >
                    <option value="loss">نقص</option>
                    <option value="gain">زيادة</option>
                  </select>
                </label>
              )}
              <label>
                الصنف والدفعة
                <select
                  required
                  name="batch"
                  value={batchId}
                  onChange={(e) => update({ batchId: e.target.value, locationId: '', destination: '' })}
                >
                  <option value="">اختر الدفعة</option>
                  {data.batches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.product_name} · {b.batch_number || b.sku} ·{' '}
                      {b.expiry_date ?? b.received_at.slice(0, 10)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                {transfer ? 'الموقع المصدر' : 'موقع التخزين'}
                <select
                  name="location"
                  required
                  value={locationId}
                  onChange={(e) => update({ locationId: e.target.value, destination: '' })}
                >
                  <option value="">اختر الموقع</option>
                  {data.locations.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name} · {l.code}
                    </option>
                  ))}
                </select>
              </label>
              {transfer && (
                <label>
                  الموقع المستلم
                  <select
                    name="destination"
                    value={draft.destination}
                    required
                    onChange={(e) => update({ destination: e.target.value })}
                  >
                    <option value="">اختر موقعًا آخر</option>
                    {data.locations
                      .filter((l) => l.id !== locationId)
                      .map((l) => (
                        <option key={l.id} value={l.id}>
                          {l.name} · {l.code}
                        </option>
                      ))}
                  </select>
                </label>
              )}
              <label>
                الكمية بالوحدة الأساسية {batch && `(${batch.unit})`}
                <input
                  name="quantity"
                  required
                  inputMode="numeric"
                  maxLength={19}
                  value={draft.quantity}
                  onChange={(e) => update({ quantity: e.target.value })}
                />
              </label>
              {batch && locationId && (
                <small>
                  المتاح بعد الحجز: {fmt(source?.available_base ?? '0')} {batch.unit}
                </small>
              )}
            </>
          )}
          <label>
            سبب العملية
            <input
              required
              name="reason"
              maxLength={500}
              value={draft.reason}
              onChange={(e) => update({ reason: e.target.value })}
            />
          </label>
          {error && <Notice kind="error">{error}</Notice>}
        </form>
      )}
    </DialogFrame>
  );
}
