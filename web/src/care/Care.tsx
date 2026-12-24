import { useEffect, useMemo, useState } from 'react';
import { z } from 'zod';
import { api, type Workspace } from '../dashboard';
import { Button, Icon } from '../ui/controls';
import { isRecord } from '../lib/errors';
import { sessionUser, authPath } from '../lib/session';
import {
  client,
  statuses,
  types,
  orders,
  prescription,
  treatment,
  date,
  errorText,
  type Entry,
  type Orders,
} from './model';
import { Intake } from './Forms';
import { Detail } from './Detail';
import { PatientMenu } from './PatientMenu';
import { TreatmentReviewWorkspace } from './TreatmentReviewWorkspace';
import './care.css';
export default function Care({ staff }: { staff?: Workspace }) {
  const [hash, route] = useState(() => location.hash || (staff?.permissions?.includes('treatment_requests.read') ? '#treatment' : '')),
    [viewer, set] = useState(staff?.viewerId),
    [profileName, setProfileName] = useState('حساب العميل'),
    [error, fail] = useState('');
  useEffect(() => {
    const change = () => route(location.hash);
    async function check() {
      try {
        const user = await sessionUser(api);
        if (!user) return location.replace(authPath('/app/login', location.pathname + location.hash));
        if (viewer && viewer !== user.id) return location.reload();
        if (!staff && !user.permissions.includes('customer.self.read')) return location.replace('/app/store');
        if (staff) {
          const ctx = await api.request('/admin/branch-context');
          if (!isRecord(ctx)) throw Error();
          if (ctx.activeBranchId !== staff.activeBranchId) return location.reload();
        }
        set(user.id);
        setProfileName(user.display_name || 'حساب العميل');
      } catch (e) {
        fail(errorText(e));
      }
    }
    if (!viewer) void check();
    window.addEventListener('hashchange', change);
    window.addEventListener('focus', check);
    window.addEventListener('pageshow', check);
    return () => {
      window.removeEventListener('hashchange', change);
      window.removeEventListener('focus', check);
      window.removeEventListener('pageshow', check);
    };
  }, [staff, viewer]);
  const allowed = (p: string) => !staff || staff.permissions?.includes(p);
  const rx =
    !!allowed('prescriptions.read') && (hash !== '#treatment' || !allowed('treatment_requests.read'));
  return (
    <div className={'care ' + (staff ? '' : 'patient')}>
      <div className="care-head">
        <div>
          <small>
            {staff ? staff.branches.find((b) => b.id === staff.activeBranchId)?.name : 'الصيدلية الحديثة'}
          </small>
          <h1>{staff ? 'مراجعات الفرع' : 'رعايتي الصحية'}</h1>
        </div>
        {!staff && (
        <div className="care-head-actions">
          <a href="/app/store">العودة للمتجر →</a>
          <PatientMenu name={profileName} />
        </div>
      )}
      </div>
      <div className="care-nav">
        {allowed('prescriptions.read') && (
          <a href="#prescriptions" aria-current={rx}>
            <Icon name="prescription" />
            الوصفات الطبية
          </a>
        )}
        {allowed('treatment_requests.read') && (
          <a href="#treatment" aria-current={!rx}>
            <Icon name="chat" />
            العلاج والاستشارات
          </a>
        )}
      </div>
      {error ? (
        <p role="alert">
          {error} <a href={location.pathname}>إعادة التحميل</a>
        </p>
      ) : viewer ? (
        staff && !rx ? <TreatmentReviewWorkspace staff={staff} /> :
        <Board key={hash + viewer} viewer={viewer} rx={rx} staff={staff} />
      ) : (
        'جارٍ التحقق من الحساب…'
      )}
    </div>
  );
}
const filters = {
  new: 'الجديدة',
  unread: 'غير المقروءة',
  awaiting_patient: 'بانتظار العميل',
  needs_info: 'تحتاج توضيحًا',
  completed: 'المكتملة',
};
type Data = { entries: Entry[]; orders: Orders; pharmacist: boolean; detail?: Entry | undefined };
export function queueUrl(path: string, filter: string, rx: boolean) {
  if (!filter) return path + '?limit=100';
  if (rx) return path + '?limit=100&status=' + encodeURIComponent(filter);
  return path + '?limit=100' + (filter === 'unread' ? '&unread=true' : '&filter=' + encodeURIComponent(filter));
}
function Board({ staff, viewer, rx }: { staff?: Workspace | undefined; viewer: string; rx: boolean }) {
  const branch = staff?.activeBranchId ?? undefined,
    call = useMemo(() => client(viewer, branch), [branch, viewer]);
  const path = (staff ? '' : '/customer') + (rx ? '/prescriptions' : '/treatment-requests');
  const [filter, select] = useState(!rx && new URLSearchParams(location.search).get('unread') === 'true' ? 'unread' : ''),
    [selected, open] = useState(new URLSearchParams(location.search).get('request') || ''),
    [version, bump] = useState(0),
    [data, set] = useState<Data>(),
    [error, fail] = useState(''),
    [notice, notify] = useState('');
  function refresh(id = selected, message = '') {
    set(undefined);
    fail('');
    open(id);
    notify(message);
    bump((v) => v + 1);
  }
  useEffect(() => {
    let live = true;
    async function read() {
      const payload = await call(
        queueUrl(path, filter, rx),
      );
      const list = isRecord(payload) ? payload : {};
      const entries: Entry[] = rx
        ? z.array(prescription).parse(list.prescriptions)
        : z.array(treatment).parse(list.requests);
      if (branch && entries.some((r) => r.branchId !== branch)) throw Error();
      const owned =
        !staff && rx
          ? z
              .object({ viewerId: z.literal(viewer), orders })
              .parse(await call('/customer/orders?workspace=1')).orders
          : [];
      let detail: Entry | undefined;
      if (selected) {
        if (rx && !staff) detail = entries.find((r) => r.id === selected);
        else {
          const payload = await call(path + '/' + encodeURIComponent(selected));
          const result = isRecord(payload) ? payload : {};
          detail = rx ? prescription.parse(result.prescription) : treatment.parse(result.request);
        }
        if (detail?.id !== selected || (branch && detail.branchId !== branch)) throw Error();
      }
      if (live) set({ entries, orders: owned, pharmacist: list.pharmacist === true, detail });
    }
    read().catch((e) => {
      if (live) fail(errorText(e));
    });
    return () => {
      live = false;
    };
  }, [version, selected, filter, call, path, branch, rx, staff, viewer]);
  useEffect(() => {
    if (data && selected) document.querySelector<HTMLElement>('.care-detail')?.focus();
  }, [data, selected]);
  const can =
    !staff ||
    (!!staff.permissions?.includes(rx ? 'prescriptions.review' : 'treatment_requests.review') &&
      (!rx || data?.pharmacist === true));
  return (
    <>
      <div className="care-tools">
        {staff && (
          <select
            aria-label="تصفية السجل"
            value={filter}
            onChange={(e) => {
              select(e.target.value);
              refresh('');
            }}
          >
            <option value="">كل الحالات</option>
            {Object.entries(
              rx
                ? {
                    pending_review: statuses.pending_review,
                    in_review: statuses.in_review,
                    approved: statuses.approved,
                    rejected: statuses.rejected,
                  }
                : filters,
            ).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        )}
        <Button className="quiet care-refresh" icon="refresh" onClick={() => refresh()}>تحديث السجل</Button>
        {selected && (
          <button onClick={() => refresh('')}>
            {staff ? 'إغلاق التفاصيل' : rx ? 'رفع وصفة جديدة' : 'طلب جديد'}
          </button>
        )}
      </div>
      {notice && !data && <p role="status">{notice}</p>}
      {error ? (
        <p role="alert">{error}</p>
      ) : !data ? (
        'تحميل السجل…'
      ) : (
        <div className="care-grid">
          <div className="care-panel">
            <h2>
              {staff ? 'قائمة المراجعة' : rx ? 'سجل الوصفات' : 'طلباتي العلاجية'} · {data.entries.length}
            </h2>
            {!data.entries.length && <p>لا توجد سجلات هنا بعد.</p>}
            {data.entries.map((r) => {
              const tx = 'requestType' in r;
              const unread = selected !== r.id && tx && (staff ? r.unreadStaffMessages : r.unreadCount);
              return (
                <button
                  key={r.id}
                  className="care-row"
                  aria-pressed={selected === r.id}
                  onClick={() => refresh(r.id)}
                >
                  <strong>{r.customerName || (tx ? types[r.requestType] : 'وصفة طبية')}</strong>
                  <span>{statuses[r.status]}</span>
                  <small>
                    {staff && tx ? types[r.requestType] + ' · ' : ''}
                    {date(tx ? r.createdAt : r.submittedAt)}{' '}
                    {r.orderId &&
                      (data.orders.find((o) => o.id === r.orderId)?.orderNumber || '· مرتبط بطلب')}{' '}
                    {unread ? ' · رسائل جديدة: ' + unread : ''}
                  </small>
                </button>
              );
            })}
            {data.entries.length === 100 && <small>تظهر أول 100 نتيجة فقط.</small>}
          </div>
          {data.detail ? (
            <div className="care-panel care-detail" tabIndex={-1}>
              {notice && <strong role="status">{notice}</strong>}
              <button onClick={() => refresh('')}>العودة للسجل</button>
              <Detail
                call={call}
                staff={!!staff}
                can={can}
                path={path + '/' + encodeURIComponent(selected)}
                item={data.detail}
                done={() => refresh(selected, 'تم حفظ التحديث')}
              />
            </div>
          ) : staff ? (
            <div className="care-panel care-empty">
              <Icon name={rx ? 'prescription' : 'chat'} />
              <h2>اختر سجلًا للمراجعة</h2>
              <p>تظهر التفاصيل والمرفقات المحمية عند الطلب فقط.</p>
            </div>
          ) : (
            <Intake
              orders={data.orders}
              rx={rx}
              path={path}
              call={call}
              done={(id) => refresh(id, 'تم الإرسال بنجاح')}
            />
          )}
        </div>
      )}
    </>
  );
}
