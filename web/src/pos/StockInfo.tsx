import { Button, Icon } from '../ui/controls';
import { DialogActions, DialogCancel } from '../ui/dialog';
import { daysLeft, expiryDay, isNearExpiry } from '../lib/expiry';
import { Modal } from './shared';
import { count, type Shortage, type Stock } from './stock';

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

export function StockBadge({ stock }: { stock: Stock | undefined }) {
  if (!stock) return null;
  const available = BigInt(stock.availableBase),
    first = stock.batches[0]?.expiryDate ?? null;
  return (
    <>
      <small
        className={
          'till-stock ' + (!available ? 'out' : available <= BigInt(stock.lowStockThreshold) ? 'low' : 'ok')
        }
      >
        {available ? 'المتاح ' + count(available, stock.unitName) : 'نفد المخزون'}
      </small>
      {first && isNearExpiry(first, stock.today, stock.expiryAlertDays) && (
        <small className="till-stock low">تنتهي {expiryDay(first)}</small>
      )}
    </>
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
    <Modal title={empty ? 'نفد المخزون' : 'المخزون غير كافٍ'} dismissible close={close}>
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
      <DialogActions>
        {action && <Button onClick={action.run}>{action.label}</Button>}
        <DialogCancel>{action ? 'تعديل يدوي' : 'حسنًا'}</DialogCancel>
      </DialogActions>
    </Modal>
  );
}
