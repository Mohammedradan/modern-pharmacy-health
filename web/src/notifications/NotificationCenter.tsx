import { useEffect, useState } from 'react';
import { z } from 'zod';
import { api, type Workspace } from '../dashboard';
import { Icon } from '../ui/controls';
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
const labels: Record<string, string> = {
  medicine_name: 'طلب دواء',
  symptom_consultation: 'استشارة صيدلانية',
  prescription_image: 'طلب بوصفة أو صورة',
};
function date(value: string) {
  return new Date(value).toLocaleString('ar-YE', { dateStyle: 'medium', timeStyle: 'short' });
}

export function NotificationCenter({ workspace, enabled }: { workspace: Workspace; enabled: boolean }) {
  const branch = workspace.activeBranchId;
  const permitted = workspace.permissions?.includes('treatment_requests.read') === true &&
    workspace.pages.some((page) => page.path === '/app/review');
  const [items, setItems] = useState<z.infer<typeof requestRow>[]>([]);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(false);
  const unreadRequests = items.length;

  useEffect(() => {
    let live = true;
    let timer: number | undefined;
    let inFlight = false;
    let initial = true;
    setItems([]);
    setError(false);
    if (!enabled || !permitted || !branch) {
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
        const result = responseSchema.parse(
          await api.request('/treatment-requests?unread=true&limit=100', { expectedViewer: workspace.viewerId, expectedBranch: branch }),
        );
        if (result.requests.some((item) => item.branchId !== branch)) {
          throw new Error('Branch context changed');
        }
        if (live) {
          setItems(result.requests.filter((item) => item.unreadStaffMessages > 0));
          setError(false);
        }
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
  }, [enabled, permitted, branch, workspace.viewerId]);

  if (!enabled || !permitted || !branch) return null;
  return (
    <details className="notification-center">
      <summary aria-label={unreadRequests ? 'طلبات بها رسائل غير مقروءة، ' + unreadRequests : 'الرسائل غير المقروءة'}>
        <Icon name="bell" />
        {unreadRequests > 0 && <span className="notification-count">{unreadRequests >= 100 ? '99+' : unreadRequests}</span>}
      </summary>
      <section className="notification-panel" aria-label="الرسائل غير المقروءة">
        <header>
          <div>
            <strong>رسائل طلبات العلاج</strong>
            <small>{unreadRequests ? unreadRequests + ' طلبات بها رسائل غير مقروءة' : 'لا توجد رسائل غير مقروءة'}</small>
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
        {error && <p className="notification-error" role="alert">تعذّر تحديث الرسائل. ستتم إعادة المحاولة تلقائيًا.</p>}
      </section>
    </details>
  );
}
