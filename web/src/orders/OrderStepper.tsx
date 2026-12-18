import { orderStatuses, statusLabel } from '../lib/statuses';
import { formatDateTime } from '../lib/formatters';
import { Icon } from '../ui/controls';

type FulfillmentMethod = 'delivery' | 'pickup' | string;
type OrderStep = { key: string; label: string; state: 'complete' | 'current' | 'upcoming' | 'issue'; occurredAt?: string };
type OrderEventTime = { toStatus: string | null; occurredAt: string };

const deliverySteps = [
  { key: 'submitted', label: 'تم إرسال الطلب' },
  { key: 'under_review', label: 'مراجعة الصيدلية' },
  { key: 'accepted', label: 'قُبل الطلب' },
  { key: 'preparing', label: 'تجهيز الطلب' },
  { key: 'ready', label: 'جاهز للتوصيل' },
  { key: 'dispatched', label: 'خرج للتسليم' },
  { key: 'delivered', label: 'تم التسليم' },
] as const;
const pickupSteps = [
  ...deliverySteps.slice(0, 5).map((step) => step.key === 'ready' ? { ...step, label: 'جاهز للاستلام' } : step),
  { key: 'delivered', label: 'تم الاستلام من الفرع' },
] as const;

/**
 * The customer endpoint exposes only the current order status, not order_events.
 * This stepper therefore displays inferred workflow progress only; it never
 * assigns timestamps or presents this as a historical event log.
 */
export function orderProgress(status: string, method: FulfillmentMethod) {
  if (status === 'needs_revalidation') {
    return {
      steps: [] as OrderStep[],
      message: 'يحتاج الطلب إلى إعادة التحقق قبل متابعة التجهيز أو التسليم.',
    };
  }
  if (status === 'cancelled' || status === 'rejected') {
    return {
      steps: [] as OrderStep[],
      message: `الحالة الحالية: ${statusLabel(orderStatuses, status)}.`,
    };
  }

  const steps = method === 'pickup' ? pickupSteps : deliverySteps;
  const effectiveStatus = status === 'delivery_failed' ? 'dispatched' : status;
  const currentIndex = steps.findIndex((step) => step.key === effectiveStatus);
  if (currentIndex < 0) {
    return {
      steps: [] as OrderStep[],
      message: `الحالة الحالية: ${statusLabel(orderStatuses, status)}.`,
    };
  }
  return {
    steps: steps.map((step, index): OrderStep => ({
      ...step,
      state: status === 'delivery_failed' && step.key === 'dispatched'
        ? 'issue'
        : index < currentIndex
          ? 'complete'
          : index === currentIndex
            ? 'current'
            : 'upcoming',
    })),
    message: status === 'delivery_failed' ? 'تعذّر التسليم؛ راجع الطلب مع الصيدلية.' : '',
  };
}

export function OrderStepper({
  status,
  method,
  events,
}: {
  status: string;
  method: FulfillmentMethod;
  events?: OrderEventTime[];
}) {
  const progress = orderProgress(status, method);
  const eventTimes = new Map(
    (events ?? [])
      .filter((event) => event.toStatus)
      .map((event) => [event.toStatus as string, event.occurredAt] as const),
  );
  const steps = progress.steps.map((step) => ({
    ...step,
    ...(eventTimes.has(step.key) ? { occurredAt: eventTimes.get(step.key)! } : {}),
  }));
  return (
    <section className="order-stepper" aria-label="تتبع حالة الطلب">
      {steps.length ? (
        <ol>
          {steps.map((step) => (
            <li key={step.key} data-state={step.state} aria-current={step.state === 'current' || step.state === 'issue' ? 'step' : undefined}>
              <span className="order-step-marker" aria-hidden="true">{step.state === 'complete' ? <Icon name="check" /> : null}</span>
              <span>{step.label}{step.occurredAt && <time dateTime={step.occurredAt}>{formatDateTime(step.occurredAt)}</time>}</span>
            </li>
          ))}
        </ol>
      ) : (
        <p className="order-stepper-state" role="status">{progress.message}</p>
      )}
      {progress.message && progress.steps.length > 0 && <p className="order-stepper-state" role="status">{progress.message}</p>}
      <small>{events?.length ? 'تُعرض أوقات المراحل المسجلة في سجل الطلب.' : 'يعرض هذا المسار الحالة الحالية؛ سجل أوقات انتقال الطلب غير متاح في حساب العميل.'}</small>
    </section>
  );
}
