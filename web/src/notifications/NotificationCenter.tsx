import { useEffect, useState } from 'react';
import { z } from 'zod';
import { api, type Workspace } from '../dashboard';
import { Icon } from '../ui/controls';
import { formatDateTime } from '../lib/formatters';
import { orderQueueSchema } from '../contracts/orders';
import './notifications.css';

const requestRow = z.object({
  id: z.string().min(1),
  branchId: z.string().min(1),
  requestType: z.enum(['medicine_name', 'symptom_consultation', 'prescription_image']),
  status: z.string(),
  customerName: z.string().nullish(),
  medicineName: z.string().nullish(),
  createdAt: z.string(),
  unreadStaffMessages: z.number().int().nonnegative(),
});
const responseSchema = z.object({ requests: z.array(requestRow) });
const prescriptionListSchema = z.object({
  pharmacist: z.boolean(),
  prescriptions: z.array(z.object({ id: z.string(), branchId: z.string() })),
});
const labels: Record<string, string> = {
  medicine_name: 'طلب دواء',
  symptom_consultation: 'استشارة صيدلانية',
  prescription_image: 'طلب بوصفة أو صورة',
};
function date(value: string) {
  return formatDateTime(value);
}

export function NotificationCenter({ workspace, enabled }: { workspace: Workspace; enabled: boolean }) {
  const branch = workspace.activeBranchId;
  const permissions = workspace.permissions ?? [];
  const pages = workspace.pages.map((page) => page.path);
  const canOrders = permissions.includes('orders.read') && pages.includes('/app/orders');
  const canPrescriptions = permissions.includes('prescriptions.review') && pages.includes('/app/review');
  const permitted = permissions.includes('treatment_requests.read') && pages.includes('/app/review');
  const [items, setItems] = useState<z.infer<typeof requestRow>[]>([]);
  const [newOrders, setNewOrders] = useState(0);
  const [pendingPrescriptions, setPendingPrescriptions] = useState(0);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(false);
  const attentionCount = items.length + newOrders + pendingPrescriptions;

  useEffect(() => {
    let live = true;
    let timer: number | undefined;
    let inFlight = false;
    let initial = true;
    setItems([]);
    setNewOrders(0);
    setPendingPrescriptions(0);
    setError(false);
    if (!enabled || (!permitted && !canOrders && !canPrescriptions) || !branch) {
      setLoading(false);
      return;
    }
    const stop = () => {
      if (timer !== undefined) {
        window.clearInterval(timer);
        timer = undefined;
      }
    };
    const poll = async () => {
      if (!live || document.hidden || inFlight) return;
      inFlight = true;
      if (initial) setLoading(true);
      try {
        const options = { expectedViewer: workspace.viewerId, expectedBranch: branch };
        const jobs: Promise<void>[] = [];
        if (permitted)
          jobs.push(
            api
              .request('/treatment-requests?unread=true&limit=100', options)
              .then((payload) => {
                const result = responseSchema.parse(payload);
                if (result.requests.some((item) => item.branchId !== branch))
                  throw new Error('Branch context changed');
                if (live) setItems(result.requests.filter((item) => item.unreadStaffMessages > 0));
              }),
          );
        if (canOrders)
          jobs.push(
            api.request('/orders?workspace=1&page=1', options).then((payload) => {
              const queue = orderQueueSchema.parse(payload);
              if (queue.branchId !== branch) throw new Error('Branch context changed');
              if (live) setNewOrders(queue.counts.submitted ?? 0);
            }),
          );
        if (canPrescriptions)
          jobs.push(
            api
              .request('/prescriptions?status=pending_review&limit=100', options)
              .then((payload) => {
                const list = prescriptionListSchema.parse(payload);
                if (list.prescriptions.some((item) => item.branchId !== branch))
                  throw new Error('Branch context changed');
                if (live && list.pharmacist) setPendingPrescriptions(list.prescriptions.length);
                else if (live) setPendingPrescriptions(0);
              }),
          );
        await Promise.all(jobs);
        if (live) setError(false);
      } catch {
        if (live) setError(true);
      } finally {
        inFlight = false;
        if (live && initial) setLoading(false);
        initial = false;
      }
    };
    const start = () => {
      if (!live || document.hidden || timer !== undefined) return;
      void poll();
      timer = window.setInterval(() => void poll(), 30000);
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
  }, [enabled, permitted, canOrders, canPrescriptions, branch, workspace.viewerId]);

  if (!enabled || (!permitted && !canOrders && !canPrescriptions) || !branch) return null;
  return (
    <details className="notification-center">
      <summary
        aria-label={
          attentionCount
            ? 'عناصر تحتاج انتباهك، ' + attentionCount
            : 'الإشعارات والمتابعات'
        }
      >
        <Icon name="bell" />
        {attentionCount > 0 && (
          <span className="notification-count">{attentionCount >= 100 ? '99+' : attentionCount}</span>
        )}
      </summary>
      <section className="notification-panel" aria-label="متابعات الفرع">
        <header>
          <div>
            <strong>متابعات الفرع</strong>
            <small>
              {attentionCount
                ? attentionCount + ' عناصر تحتاج انتباهك'
                : 'لا توجد عناصر تحتاج انتباهك حاليًا'}
            </small>
          </div>
        </header>
        {canOrders && (
          <a className="notification-ops" href="/app/orders?status=submitted">
            <span className="notification-icon">
              <Icon name="orders" />
            </span>
            <span className="notification-copy">
              <strong>طلبات جديدة بانتظار المراجعة</strong>
              <small>{newOrders ? newOrders + ' طلبات' : 'لا توجد طلبات جديدة'}</small>
            </span>
            {newOrders > 0 && <bdi className="notification-unread">{newOrders}</bdi>}
          </a>
        )}
        {canPrescriptions && (
          <a className="notification-ops" href="/app/review#prescriptions">
            <span className="notification-icon">
              <Icon name="prescription" />
            </span>
            <span className="notification-copy">
              <strong>وصفات بانتظار الاعتماد</strong>
              <small>{pendingPrescriptions ? pendingPrescriptions + ' وصفات' : 'لا توجد وصفات معلقة'}</small>
            </span>
            {pendingPrescriptions > 0 && (
              <bdi className="notification-unread">{pendingPrescriptions}</bdi>
            )}
          </a>
        )}
        {permitted && (
          <>
            <header>
              <div>
                <strong>رسائل طلبات العلاج</strong>
                <small>
                  {items.length
                    ? items.length + ' طلبات بها رسائل غير مقروءة'
                    : 'لا توجد رسائل غير مقروءة'}
                </small>
              </div>
              <a href="/app/review?unread=true#treatment">عرض الكل</a>
            </header>
            {loading && !items.length ? (
              <p role="status">جارٍ تحديث الرسائل…</p>
            ) : error && !items.length ? (
              <p className="notification-empty" role="status">تعذّر تحميل الرسائل.</p>
            ) : items.length ? (
              <ul>
                {items.slice(0, 8).map((item) => (
                  <li key={item.id}>
                    <a href="/app/review?unread=true#treatment">
                      <span className="notification-icon"><Icon name="chat" /></span>
                      <span className="notification-copy">
                        <strong>{item.customerName || 'عميل'}</strong>
                        <small>{item.medicineName || labels[item.requestType]}</small>
                        <small>{date(item.createdAt)}</small>
                      </span>
                      <bdi className="notification-unread">{item.unreadStaffMessages}</bdi>
                    </a>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="notification-empty" role="status">كل الرسائل مقروءة حاليًا.</p>
            )}
            {items.length > 8 && <p className="notification-empty">تظهر أحدث 8 طلبات هنا؛ افتح القائمة لعرض البقية.</p>}
          </>
        )}
        {error && <p className="notification-error" role="alert">تعذّر تحديث المتابعات. ستتم إعادة المحاولة تلقائيًا.</p>}
      </section>
    </details>
  );
}
