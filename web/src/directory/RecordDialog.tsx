import { useState, useEffect, useRef, type FormEvent } from 'react';
import { z } from 'zod';
import { api } from '../dashboard';
import { invalidateSummaryCache } from '../summary-cache';
import { writer } from '../command';
import { isApiError, isRecord } from '../lib/errors';
import { formatDateTime } from '../lib/formatters';
import type { PlatformRequestOptions } from '../lib/api-client';
import { Button, Notice } from '../ui/controls';
import { confirmAction } from '../ui/confirm';
import { DialogActions, DialogCancel, DialogFrame } from '../ui/dialog';
import { confirmDiscard, useUnsavedChanges, type UnsavedGuard } from '../ui/unsaved';
import { statusLabel } from '../orders';
import {
  customerPath,
  amount,
  readDetails,
  readInvoices,
  totals,
  labels,
  date,
  message,
  type Branch,
  type Mode,
  type RecordRow,
  type Details,
  type Invoice,
} from './model';

function ClientInfo({ data }: { data: Details }) {
  const c = data.customer;
  return (
    <>
      <dl>
        <div>
          <dt>حالة الحساب</dt>
          <dd>{labels[c.status]}</dd>
        </div>
        <div>
          <dt>آخر دخول</dt>
          <dd>{date(c.lastLoginAt)}</dd>
        </div>
      </dl>
      {data.accounts && (
        <>
          <h3>الحسابات المالية</h3>
          {!data.accounts.length && <small>لا يوجد حساب ائتماني في هذا الفرع.</small>}
          {data.accounts.map((a) => (
            <article key={a.id}>
              الرصيد <bdi>{amount(a.balance, a.scale, a.currency)}</bdi> · حد الائتمان{' '}
              <bdi>{amount(a.creditLimit, a.scale, a.currency)}</bdi>
              {a.entries.map((e) => (
                <small key={e.id}>
                  {date(e.date)} · {e.type === 'invoice_debit' ? 'فاتورة' : 'دفعة'} ·{' '}
                  <bdi>{amount(e.amount, a.scale, a.currency)}</bdi>
                </small>
              ))}
            </article>
          ))}
        </>
      )}
      {data.invoices && (
        <>
          <h3>آخر الفواتير · {data.invoices.length}</h3>
          {!data.invoices.length && <small>لا توجد فواتير صادرة لهذا العميل في الفرع.</small>}
          {data.invoices.map((i) => (
            <article key={i.id}>
              <strong>
                <bdi>{i.invoiceNumber}</bdi>
              </strong>{' '}
              · <bdi>{i.saleNumber}</bdi> · {date(i.issuedAt)}
              <div>
                الإجمالي <bdi>{amount(i.totalMinor, i.scale, i.currencyCode)}</bdi> · المدفوع{' '}
                <bdi>{amount(i.paidMinor, i.scale, i.currencyCode)}</bdi>
                {BigInt(i.creditMinor) > 0n && (
                  <>
                    {' '}· الآجل <bdi>{amount(i.creditMinor, i.scale, i.currencyCode)}</bdi>
                  </>
                )}
              </div>
              <small>
                {i.status === 'issued' ? 'صادرة' : 'مسودة'} ·{' '}
                {{
                  paid: 'مسدّدة',
                  partial: 'مسدّدة جزئيًا',
                  credit: 'آجلة على الحساب',
                  unsettled: 'غير مسدّدة',
                }[i.settlementStatus] ?? i.settlementStatus}
              </small>
            </article>
          ))}
        </>
      )}
      <h3>أحدث الطلبات · {c.orderCount} إجمالًا</h3>
      {!data.orders.length && <small>لا توجد طلبات في هذا الفرع.</small>}
      {data.orders.map((o) => (
        <article key={o.id}>
          <strong>
            <bdi>{o.orderNumber}</bdi>
          </strong>{' '}
          · {statusLabel(o.status)}
          <small>
            {date(o.submittedAt)} · {o.deliveryMethod === 'delivery' ? 'توصيل' : 'استلام'}
          </small>
        </article>
      ))}
      <h3>العناوين</h3>
      {!data.addresses.length && <small>لا توجد عناوين محفوظة.</small>}
      {data.addresses.map((a) => (
        <article key={a.id}>
          {[a.label, a.city, a.addressText, a.deliveryNotes].filter(Boolean).join(' · ')}
        </article>
      ))}
    </>
  );
}
function InvoiceInfo({ items }: { items: Invoice[] }) {
  return (
    <>
      <h3>فواتير المورد · {items.length}</h3>
      {!items.length ? (
        <small>لا توجد فواتير في الفرع.</small>
      ) : (
        <div className="dir-balance">
          إجمالي المتبقي{' '}
          {totals(items).map((v) => (
            <bdi key={v}>{v}</bdi>
          ))}
        </div>
      )}
      {items.map((i) => {
        const show = (v: string) => <bdi>{amount(v, i.currency_minor_scale, i.currency_code)}</bdi>;
        return (
          <article key={i.id}>
            <strong>
              <bdi>{i.invoice_number}</bdi>
            </strong>{' '}
            · {date(i.invoice_date)}
            <div>
              الإجمالي {show(i.total_minor)} · المتبقي {show(i.outstanding_minor)}
            </div>
            <small>
              المدفوع {show(i.paid_minor)} · المردود {show(i.returned_minor)}
            </small>
          </article>
        );
      })}
    </>
  );
}
const fields = [
  ['name', 'اسم المورد', 160],
  ['code', 'رمز المورد', 40],
  ['phone', 'الهاتف', 40],
  ['email', 'البريد الإلكتروني', 160],
  ['taxNumber', 'الرقم الضريبي', 80],
  ['address', 'العنوان', 300],
] as const;
const issued = z.object({
  userId: z.string().min(1).optional(),
  enrollmentToken: z.string().min(1),
  expiresAt: z.iso.datetime(),
  identifier: z.string().optional(),
});
type Props = {
  mode: Mode;
  row?: RecordRow | undefined;
  branchId: string;
  branchName: string;
  branches: Branch[];
  /** `users.account.manage`: suspend or reactivate an existing login. */
  manage: boolean;
  /** `customers.account.link`: create the login link and its activation token. */
  canLink: boolean;
  canResetPassword: boolean;
  invoices: boolean;
  /** Opened straight from the directory's row action for a pending customer. */
  intent?: 'activate' | undefined;
  close: () => void;
  refresh: (text: string) => void;
};
export function RecordDialog({
  mode,
  row,
  branchId,
  branchName,
  branches,
  manage,
  canLink,
  canResetPassword,
  invoices,
  intent,
  close,
  refresh,
}: Props) {
  const client = mode === 'customers',
    supplier = row && 'code' in row ? row : undefined,
    customer = row && 'displayName' in row ? row : undefined;
  const [view, show] = useState<'detail' | 'edit' | 'status' | 'activate'>(
    row ? (intent === 'activate' && client ? 'activate' : 'detail') : 'edit',
  );
  const [data, setData] = useState<Details>();
  const [items, setItems] = useState<Invoice[]>();
  const [error, fail] = useState('');
  const [busy, setBusy] = useState(false);
  const [unknown, uncertain] = useState(false);
  const [activation, setActivation] = useState<z.infer<typeof issued>>();
  const [activationPurpose, setActivationPurpose] = useState<'create' | 'reset' | 'reissue'>('create');
  const [copied, markCopied] = useState(false),
    [manual, copyFailed] = useState(false),
    linkField = useRef<HTMLInputElement>(null);
  const [write] = useState(() => writer(branchId));
  useEffect(() => {
    let live = true;
    async function load() {
      if (customer) {
        const result = await readDetails(branchId, customer.id);
        if (live) setData(result);
      } else if (supplier && invoices) {
        const result = await readInvoices(branchId, supplier.id);
        if (live) setItems(result);
      }
    }
    load().catch((e) => {
      if (live) fail(message(e));
    });
    return () => {
      live = false;
    };
  }, [row, branchId, invoices]);
  const active = supplier?.isActive ?? data?.customer.status !== 'suspended';
  const action = active ? (client ? 'تعليق الحساب' : 'تعطيل المورد') : 'إعادة التفعيل';
  const title = activation
    ? activationPurpose === 'create' ? 'تم إنشاء الحساب' : activationPurpose === 'reset' ? 'رابط إعادة تعيين كلمة المرور' : 'رابط تفعيل جديد'
    : view === 'detail'
      ? 'تفاصيل ' + (client ? 'العميل' : 'المورد')
      : view === 'status'
        ? action
        : view === 'activate'
          ? 'تفعيل حساب العميل'
          : (row ? 'تعديل ' : 'إضافة ') + (client ? 'عميل' : 'مورد');
  const current = data?.customer ?? row;
  const link =
    activation &&
    location.origin +
      '/app/enroll#' +
      new URLSearchParams({
        ...(activation.userId ? { userId: activation.userId } : { identifier: activation.identifier ?? '' }),
        enrollmentToken: activation.enrollmentToken,
      });
  // The link cannot be shown again, so every way out of this step asks first.
  const leaving = copied
    ? {
        title: 'إغلاق نافذة الرابط؟',
        message: 'نُسخ الرابط إلى الحافظة. تأكد من تسليمه للعميل أو حفظه في مكان آمن؛ لن يظهر مجددًا بعد الإغلاق.',
        confirmLabel: 'إغلاق النافذة',
        cancelLabel: 'العودة للرابط',
      }
    : {
        title: 'لم تنسخ الرابط بعد',
        message: 'يظهر هذا الرابط مرة واحدة فقط ولا يمكن استرجاعه. إذا أغلقت النافذة الآن فستحتاج إلى إصدار رابط جديد.',
        confirmLabel: 'إغلاق دون نسخ',
        cancelLabel: 'العودة للرابط',
      };
  useUnsavedChanges(!!activation, {
    title: 'مغادرة قبل تسليم الرابط؟',
    message: 'رابط العميل يظهر مرة واحدة فقط. انسخه وسلّمه قبل مغادرة الصفحة.',
    confirmLabel: 'مغادرة',
    cancelLabel: 'العودة للرابط',
  });
  const linkGuard: UnsavedGuard = {
    isDirty: () => true,
    mark: () => {},
    reset: () => {},
    leave: () => confirmDiscard(leaving),
  };
  async function copyLink() {
    if (!link) return;
    let done = false;
    try {
      await navigator.clipboard.writeText(link);
      done = true;
    } catch {
      // Plain HTTP and denied permissions have no clipboard API; copy the selection.
      linkField.current?.focus();
      linkField.current?.select();
      done = document.execCommand?.('copy') === true;
    }
    markCopied(done);
    copyFailed(!done);
  }
  function dismiss() {
    if (activation)
      refresh(
        activationPurpose === 'create'
          ? 'تم إنشاء العميل بانتظار التفعيل.'
          : activationPurpose === 'reset'
            ? 'تم إصدار رابط إعادة التعيين.'
            : 'تم إصدار رابط تفعيل جديد.',
      );
    else if (unknown) refresh('');
    else close();
  }
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy || unknown) return;
    const values = new FormData(e.currentTarget);
    const get = (k: string) => String(values.get(k) ?? '').trim();
    const status = view === 'status';
    setBusy(true);
    fail('');
    try {
      if (client) {
        const body = status
          ? { isActive: !active }
          : {
              displayName: get('displayName'),
              phone: get('phone'),
              ...(customer
                ? { targetBranchId: get('targetBranchId') }
                : { verificationNote: get('verificationNote') }),
            };
        const options: PlatformRequestOptions = {
          method: customer ? 'PATCH' : 'POST',
          body: { ...body, expectedBranchId: branchId },
        };
        invalidateSummaryCache();
        const response = await api.request(
          customerPath(branchId, customer?.id) + (status ? '/status' : ''),
          options,
        );
        const envelope = isRecord(response) ? response : {};
        const result = isRecord(envelope.result) ? envelope.result : {};
        if (!customer) {
          setActivation(issued.parse(envelope.result));
          setActivationPurpose('create');
          return;
        }
        if (status ? result.isActive !== !active : result.customerId !== customer.id) throw new Error();
      } else {
        const body = status
          ? { isActive: !active }
          : Object.fromEntries(fields.map(([key]) => [key, get(key) || null]));
        const payload = await write({
          path:
            '/suppliers' +
            (supplier ? '/' + encodeURIComponent(supplier.id) : '') +
            (status ? '/status' : ''),
          method: supplier ? 'PATCH' : 'POST',
          body,
        });
        const response = isRecord(payload) ? payload : {};
        const record = status
          ? isRecord(response.result)
            ? response.result
            : undefined
          : isRecord(response.supplier)
            ? response.supplier
            : undefined;
        if (!record?.id || (supplier && record.id !== supplier.id)) throw new Error();
      }
      refresh(status ? 'تم تحديث الحالة.' : 'تم حفظ البيانات.');
    } catch (err) {
      fail(message(err));
      uncertain(
        !isApiError(err) || !err.status || err.status >= 500 || err.code === 'BRANCH_CHANGED',
      );
    } finally {
      setBusy(false);
    }
  }
  async function reissueEnrollment() {
    if (!customer || !manage || busy) return;
    if (
      !(await confirmAction(
        `سيُصدر رابط تفعيل جديد للعميل «${customer.displayName}» ويتوقف الرابط السابق فورًا. تحقق من هوية العميل قبل المتابعة.`,
        { title: 'إصدار رابط تفعيل جديد', confirmLabel: 'إصدار الرابط', destructive: true },
      ))
    )
      return;
    setBusy(true);
    fail('');
    try {
      invalidateSummaryCache();
      const response: unknown = await api.request(customerPath(branchId, customer.id) + '/credential-enrollment', {
        method: 'POST',
        body: {},
      });
      const envelope = isRecord(response) && isRecord(response.result) ? response.result : {};
      setActivation({ ...issued.parse(envelope), identifier: customer.phone ?? undefined });
      setActivationPurpose('reissue');
    } catch (cause) {
      fail(message(cause));
    } finally {
      setBusy(false);
    }
  }
  /**
   * A pending customer may have no login at all. Provisioning creates the user,
   * links it to this branch and returns a one-time activation link, exactly like
   * the admin workspace does; `PATCH /status` cannot do this (there is no user).
   */
  async function provisionAccount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!customer || busy || unknown) return;
    const note = String(new FormData(event.currentTarget).get('verificationNote') ?? '').trim();
    if (note.length < 8) {
      fail('أدخل ملاحظة تحقق حضوري لا تقل عن 8 أحرف.');
      return;
    }
    setBusy(true);
    fail('');
    try {
      invalidateSummaryCache();
      const response: unknown = await api.request(
        customerPath(branchId, customer.id) + '/account-provision',
        { method: 'POST', body: { verificationNote: note } },
      );
      const envelope = isRecord(response) && isRecord(response.result) ? response.result : {};
      if (!envelope.enrollmentToken) {
        throw new Error('تم إنشاء الحساب، لكن تعذر إصدار رابط التفعيل. أعد المحاولة من «تفعيل الحساب».');
      }
      setActivation({ ...issued.parse(envelope), identifier: customer.phone ?? undefined });
      setActivationPurpose('create');
    } catch (cause) {
      fail(message(cause));
    } finally {
      setBusy(false);
    }
  }
  async function issuePasswordReset() {
    if (!customer || !canResetPassword || busy) return;
    if (
      !(await confirmAction(
        `سيُصدر رابط لمرة واحدة لإعادة تعيين كلمة مرور العميل «${customer.displayName}» وتنتهي جلساته الحالية. تحقق من هوية العميل قبل المتابعة.`,
        { title: 'إصدار رابط إعادة تعيين كلمة المرور', confirmLabel: 'إصدار الرابط', destructive: true },
      ))
    )
      return;
    setBusy(true);
    fail('');
    try {
      invalidateSummaryCache();
      const response: unknown = await api.request(customerPath(branchId, customer.id) + '/password', {
        method: 'POST',
        body: {},
      });
      const envelope = isRecord(response) && isRecord(response.result) ? response.result : {};
      setActivation({ ...issued.parse(envelope), identifier: customer.phone ?? undefined });
      setActivationPurpose('reset');
    } catch (cause) {
      fail(message(cause));
    } finally {
      setBusy(false);
    }
  }
  return (
    <DialogFrame
      className="dir-dialog"
      title={title}
      icon={client ? 'customers' : 'building'}
      busy={busy}
      dismissible={(view === 'detail' || view === 'activate') && !activation}
      resetKey={activation}
      {...(activation ? { guard: linkGuard } : {})}
      scrollKey={activation ?? view}
      onClose={dismiss}
    >
      <small>{branchName}</small>
      {activation ? (
        <>
          <p>{activationPurpose === 'create' ? 'سلّم رابط التفعيل للعميل المتحقق منه فقط.' : activationPurpose === 'reset' ? 'سلّم رابط إعادة التعيين للعميل بعد التحقق من هويته؛ سيتم إنهاء جلساته الحالية.' : 'سلّم رابط التفعيل الجديد للعميل بعد التحقق من هويته؛ سيُبطل الرابط السابق.'} لن يظهر مجددًا بعد إغلاق النافذة.</p>
          <label>
            رابط التفعيل لمرة واحدة
            <input
              dir="ltr"
              readOnly
              ref={linkField}
              onFocus={(e) => e.target.select()}
              value={link}
            />
          </label>
          <Button
            className={'dir-copy' + (copied ? ' quiet' : '')}
            icon={copied ? 'check' : 'clipboard'}
            onClick={() => void copyLink()}
          >
            {copied ? 'نسخ الرابط مرة أخرى' : 'نسخ الرابط'}
          </Button>
          {copied && <Notice kind="success">نُسخ الرابط. سلّمه للعميل قبل إغلاق النافذة.</Notice>}
          {manual && <Notice kind="error">تعذّر النسخ التلقائي. حدّد الرابط أعلاه وانسخه يدويًا.</Notice>}
          <small>ينتهي في {formatDateTime(activation.expiresAt)}</small>
          <DialogActions>
            <DialogCancel>تم</DialogCancel>
          </DialogActions>
        </>
      ) : view === 'detail' && row && current ? (
        <>
          <div className="dir-summary">
            <strong>{'name' in current ? current.name : current.displayName}</strong>
            <bdi dir="ltr">{current.phone || '—'}</bdi>
            <small>{current.email}</small>
          </div>
          {(canLink || manage) && (supplier || data) && (
            <div className="dir-actions">
              {canLink && (
                <Button icon="edit" onClick={() => show('edit')}>
                  تعديل البيانات
                </Button>
              )}
              {customer && data && (data.customer.status === 'pending' || data.customer.status === 'unlinked') ? (
                canLink && (
                  <Button icon="lock" className="quiet" onClick={() => show('activate')}>
                    تفعيل الحساب
                  </Button>
                )
              ) : (
                manage && (
                  <Button className={active ? 'negative' : 'quiet'} onClick={() => show('status')}>
                    {action}
                  </Button>
                )
              )}
              {canResetPassword && customer && data?.customer.status === 'active' && (
                <Button className="quiet dir-action-wide" disabled={busy} onClick={() => void issuePasswordReset()}>
                  إصدار رابط إعادة تعيين كلمة المرور
                </Button>
              )}
            </div>
          )}
          <small>تاريخ التسجيل: {date(current.createdAt)}</small>
          {supplier && (
            <dl>
              <div>
                <dt>الرمز</dt>
                <dd>{supplier.code}</dd>
              </div>
              <div>
                <dt>الرقم الضريبي</dt>
                <dd>{supplier.taxNumber || '—'}</dd>
              </div>
              <div>
                <dt>العنوان</dt>
                <dd>{supplier.address || '—'}</dd>
              </div>
            </dl>
          )}
          {data && <ClientInfo data={data} />}
          {items && <InvoiceInfo items={items} />}
          {!error && ((client && !data) || (supplier && invoices && !items)) && (
            <Notice kind="loading">تحميل التفاصيل…</Notice>
          )}
        </>
      ) : view === 'activate' && customer ? (
        <div className="dir-activate">
          {customer.accountLinked ? (
            <>
              <p>
                للعميل «{customer.displayName}» حساب مرتبط لم يُكمل التفعيل. سيُصدر رابط تفعيل جديد
                لمرة واحدة ويُبطل أي رابط سابق؛ سلّمه للعميل بعد التحقق من هويته.
              </p>
              <DialogActions>
                <Button disabled={busy} onClick={() => void reissueEnrollment()}>
                  {busy ? 'جارٍ الإصدار…' : 'إصدار رابط التفعيل'}
                </Button>
                <DialogCancel disabled={busy}>إلغاء</DialogCancel>
              </DialogActions>
            </>
          ) : (
            <form onSubmit={provisionAccount}>
              <p>
                لا يوجد حساب دخول لهذا العميل بعد. سيُنشأ الحساب، ويُربط بفرع «{branchName}»، ثم
                يُصدر رابط تفعيل لمرة واحدة يسلّمه الموظف للعميل بعد التحقق الحضوري من هويته.
              </p>
              <label>
                ملاحظة التحقق الحضوري
                <input
                  required
                  minLength={8}
                  maxLength={500}
                  name="verificationNote"
                  placeholder="مثال: تحققت من هويته شخصيًا في الصيدلية"
                />
                <small>لا تقل عن 8 أحرف، وتُسجَّل في سجل الرقابة مع العملية.</small>
              </label>
              {error && <Notice kind="error">{error}</Notice>}
              <DialogActions>
                <Button type="submit" disabled={busy || unknown}>
                  {busy ? 'جارٍ الإنشاء…' : 'إنشاء الحساب وإصدار رابط التفعيل'}
                </Button>
                <DialogCancel disabled={busy}>إلغاء</DialogCancel>
              </DialogActions>
            </form>
          )}
          {error && customer.accountLinked && <Notice kind="error">{error}</Notice>}
        </div>
      ) : (
        <form onSubmit={submit}>
          {view === 'status' ? (
            <p>
              تأكيد {action} لـ «{data?.customer.displayName ?? supplier?.name}»؟{' '}
              {active && (client ? 'ستنتهي جلسات العميل النشطة.' : 'ستبقى المستندات السابقة محفوظة.')}
            </p>
          ) : client ? (
            <>
              <label>
                الاسم الكامل
                <input
                  required
                  name="displayName"
                  maxLength={160}
                  defaultValue={data?.customer.displayName}
                />
              </label>
              <label>
                رقم الهاتف
                <input
                  required
                  name="phone"
                  type="tel"
                  dir="ltr"
                  defaultValue={data?.customer.phone ?? ''}
                />
              </label>
              {customer ? (
                <label>
                  الفرع المرتبط
                  <select name="targetBranchId" defaultValue={branchId}>
                    {branches.map((b) => (
                      <option value={b.id} key={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                  <small>نقل الحساب لا ينقل مستندات الفرع السابقة.</small>
                </label>
              ) : (
                <>
                  <label>
                    ملاحظة التحقق الحضوري
                    <input required minLength={8} maxLength={500} name="verificationNote" />
                  </label>
                  <small>بعد الحفظ يصدر رابط تفعيل لمرة واحدة.</small>
                </>
              )}
            </>
          ) : (
            fields.map(([key, label, max]) => (
              <label key={key}>
                {label}
                <input
                  required={key === 'name' || key === 'code'}
                  name={key}
                  type={key === 'email' ? 'email' : key === 'phone' ? 'tel' : 'text'}
                  maxLength={max}
                  defaultValue={supplier?.[key] ?? ''}
                />
              </label>
            ))
          )}
          {error && <Notice kind="error">{error}</Notice>}
          <DialogActions>
            <Button
              type="submit"
              className={view === 'status' && active ? 'negative' : ''}
              disabled={busy || unknown}
            >
              {busy ? 'جارٍ الحفظ…' : view === 'status' ? action : 'حفظ'}
            </Button>
            <DialogCancel disabled={busy} initialFocus={view === 'status' && active} />
          </DialogActions>
        </form>
      )}
      {error && view === 'detail' && <Notice kind="error">{error}</Notice>}
    </DialogFrame>
  );
}
