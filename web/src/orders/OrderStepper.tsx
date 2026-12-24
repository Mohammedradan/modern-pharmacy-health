import { orderStatuses, statusLabel } from '../lib/statuses';
import { formatDateTime } from '../lib/formatters';
import { Icon } from '../ui/controls';

const momentFormat = new Intl.DateTimeFormat('en-GB', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/**
 * Compact, bidi-stable `DD/MM/YYYY · HH:mm` in the viewer's local timezone:
 * pure numeric runs rendered inside dir="ltr" so Arabic commas and RLM marks
 * never scramble time, date and the ص/م suffix onto separate visual positions.
 */
export function formatOrderMoment(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return formatDateTime(value);
  const parts: Record<string, string> = {};
  for (const part of momentFormat.formatToParts(date)) parts[part.type] = part.value;
  return `${parts.day ?? ''}/${parts.month ?? ''}/${parts.year ?? ''} · ${parts.hour ?? ''}:${parts.minute ?? ''}`;
}

type FulfillmentMethod = 'delivery' | 'pickup' | string;
type OrderStep = { key: string; label: string; state: 'complete' | 'current' | 'upcoming' | 'issue'; occurredAt?: string };
type OrderEventTime = { toStatus: string | null; occurredAt: string };

const deliverySteps = [
  { key: 'under_review', label: 'موافقة الإدارة' },
  { key: 'accepted', label: 'قُبل الطلب' },
  { key: 'preparing', label: 'تجهيز الطلب' },
  { key: 'ready', label: 'جاهز للتوصيل' },
  { key: 'dispatched', label: 'خرج للتسليم' },
  { key: 'delivered', label: 'تم التسليم' },
] as const;
const pickupSteps = [
  ...deliverySteps.slice(0, 4).map((step) => step.key === 'ready' ? { ...step, label: 'جاهز للاستلام' } : step),
  { key: 'delivered', label: 'تم الاستلام من الفرع' },
] as const;

/**
 * The customer endpoint exposes only the current order status, not order_events.
 * This stepper therefore displays inferred workflow progress only; it never
 * assigns timestamps or presents this as a historical event log.
 */
export function orderProgress(
  status: string,
  method: FulfillmentMethod,
  approvalRequired: boolean = true,
) {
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

  const baseSteps = method === 'pickup' ? pickupSteps : deliverySteps;
  const steps: readonly { key: string; label: string }[] = approvalRequired
    ? baseSteps
    : status === 'under_review'
      ? baseSteps.map((step) => (step.key === 'under_review' ? { key: 'under_review', label: 'اعتماد الصيدلي' } : step))
      : baseSteps.filter((step) => step.key !== 'under_review');
  const effectiveStatus =
    status === 'delivery_failed'
      ? 'dispatched'
      : status === 'submitted'
        ? steps[0]!.key
        : status;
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
  approvalRequired = true,
}: {
  status: string;
  method: FulfillmentMethod;
  events?: OrderEventTime[];
  approvalRequired?: boolean | undefined;
}) {
  const progress = orderProgress(status, method, approvalRequired);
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
              <div className="order-step-info">
                <span className="order-step-label">{step.label}</span>
                {step.occurredAt && (
                  <time dateTime={step.occurredAt}>
                    <bdi dir="ltr">{formatOrderMoment(step.occurredAt)}</bdi>
                  </time>
                )}
              </div>
            </li>
          ))}
        </ol>
      ) : (
        <p className="order-stepper-state" role="status">{progress.message}</p>
      )}
      {progress.message && progress.steps.length > 0 && <p className="order-stepper-state" role="status">{progress.message}</p>}
      {events === undefined && (
        <small>يعرض هذا المسار الحالة الحالية؛ سجل أوقات انتقال الطلب غير متاح في حساب العميل.</small>
      )}
    </section>
  );
}
