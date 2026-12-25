import { useState } from 'react';
import { Button, Icon } from '../ui/controls';
import { DialogActions, DialogCancel } from '../ui/dialog';
import { daysLeft, expiryDay, isNearExpiry } from '../lib/expiry';
import { Modal } from './shared';
import { count, type Expiring, type Shortage, type Stock } from './stock';

type Batch = { batchNumber: string | null; expiryDate: string | null };
/** One batch with its expiry; orange inside the configured alert window. */
export function BatchLine({
  batch,
  today,
  alertDays,
  quantity,
}: {
  batch: Batch;
  today: string;
  alertDays: number;
  quantity?: string;
}) {
  const near = isNearExpiry(batch.expiryDate, today, alertDays);
  return (
    <small className={'till-batch' + (near ? ' near' : '')}>
      {near && <Icon name="warning" />}
      <span>
        دفعة <bdi>{batch.batchNumber || '—'}</bdi>
        {quantity && <> · {quantity}</>} ·{' '}
        {batch.expiryDate ? (
          <>
            تنتهي <bdi>{expiryDay(batch.expiryDate)}</bdi>
            {near && <> · المتبقي {daysLeft(batch.expiryDate, today)}</>}
          </>
        ) : (
          'بلا تاريخ صلاحية'
        )}
      </span>
    </small>
  );
}

/** The nearest expiry of what is sellable now, always on the card and the row. */
export function ExpiryChip({ stock }: { stock: Stock }) {
  const first = stock.batches[0]?.expiryDate;
  if (!first) return null;
  const near = isNearExpiry(first, stock.today, stock.expiryAlertDays);
  return (
    <small className={'till-expiry' + (near ? ' near' : '')}>
      <Icon name={near ? 'warning' : 'calendar'} />
      تنتهي <bdi dir="ltr">{expiryDay(first)}</bdi>
    </small>
  );
}

export function StockBadge({ stock }: { stock: Stock | undefined }) {
  if (!stock) return null;
  const available = BigInt(stock.availableBase);
  return (
    <>
      <small
        className={
          'till-stock ' + (!available ? 'out' : available <= BigInt(stock.lowStockThreshold) ? 'low' : 'ok')
        }
      >
        {available ? 'المتاح ' + count(available, stock.unitName) : 'نفد المخزون'}
      </small>
      <ExpiryChip stock={stock} />
    </>
  );
}

/** An item that may not be sold without a prescription; never colour alone. */
export function RxBadge() {
  return (
    <span className="till-rx">
      <Icon name="prescription" />
      يتطلب وصفة
    </span>
  );
}

/** Immediate explanation of why a quantity cannot be sold. */
export function StockAlert({
  items,
  text,
  action,
  close,
}: {
  items?: Shortage[];
  /** A server conflict that already names the item. */
  text?: string;
  action?: { label: string; run: () => void } | undefined;
  close: () => void;
}) {
  const empty = !!items?.length && items.every((i) => !i.available);
  return (
    <Modal
      title={empty ? 'نفد المخزون' : 'المخزون غير كافٍ'}
      dismissible
      close={close}
      footer={
        <DialogActions>
          {action && <Button onClick={action.run}>{action.label}</Button>}
          <DialogCancel>{action ? 'تعديل يدوي' : 'حسنًا'}</DialogCancel>
        </DialogActions>
      }
    >
      <div role="alert" className="till-short">
        {text && <p>{text}</p>}
        {items?.map((i) => (
          <p key={i.productId}>
            <strong>{i.name}</strong>
            <span>
              المتاح للبيع: <bdi>{count(i.available, i.unitName)}</bdi> · المطلوب:{' '}
              <bdi>{count(i.requested, i.unitName)}</bdi>
            </span>
          </p>
        ))}
      </div>
      <small>يشمل المتاح الدفعات الصالحة غير المحجوزة في مواقع البيع بهذا الفرع فقط.</small>
    </Modal>
  );
}

/**
 * The cashier's last check before a draft is created: the FEFO batches this
 * basket would take expire inside the alert window, so they must be reviewed on
 * the pack and announced to the customer. Orange is the app's near-expiry tone.
 */
export function ExpiryAlert({
  items,
  busy = false,
  confirm,
  close,
}: {
  items: Expiring[];
  busy?: boolean;
  confirm: () => void;
  close: () => void;
}) {
  const [reviewed, accept] = useState(false);
  return (
    <Modal
      title="صلاحية قريبة من الانتهاء"
      busy={busy}
      close={close}
      footer={
        <DialogActions>
          <Button disabled={busy || !reviewed} onClick={confirm}>
            تأكيد ومتابعة الحفظ
          </Button>
          <DialogCancel disabled={busy}>مراجعة السلة</DialogCancel>
        </DialogActions>
      }
    >
      <div role="alert" className="till-alert">
        <strong>ستُصرف الدفعات التالية لأنها الأقرب انتهاءً (FEFO)</strong>
        {items.map((item) => (
          <p key={item.productId}>
            <strong>{item.name}</strong>
            {item.batches.map((batch, index) => (
              <BatchLine
                key={index}
                batch={batch}
                today={item.today}
                alertDays={item.alertDays}
                quantity={count(batch.availableBase, item.unitName)}
              />
            ))}
          </p>
        ))}
        <p>تحقق من التاريخ المطبوع على العبوة وأبلغ العميل قبل إتمام الصرف.</p>
        <label className="till-check">
          <input
            type="checkbox"
            checked={reviewed}
            disabled={busy}
            onChange={(e) => accept(e.target.checked)}
          />
          راجعت تواريخ الصلاحية وأؤكد صرف هذه الدفعات
        </label>
      </div>
      <small>حد التنبيه المعتمد لهذا الفرع: {items[0]?.alertDays ?? 0} يومًا.</small>
    </Modal>
  );
}
