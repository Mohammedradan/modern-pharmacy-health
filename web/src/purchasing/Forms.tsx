import { useEffect, useState, type ReactNode } from 'react';
import { Button, Notice, SelectField, SearchField } from '../ui/controls';
import { confirmAction } from '../ui/confirm';
import { amount } from '../directory/model';
import { policies, type Product } from '../catalog/model';
import {
  calculateLine,
  credit,
  format,
  invoiceOptions,
  message,
  payment,
  paymentOptions,
  post,
  products,
  returnOptions,
  shortExpiryWarning,
  today,
  units,
  type Plan,
  type Receiving,
  type Receipt,
  type Bill,
  type Unit,
} from './model';
type Review = { review: (p: Plan) => void };
export function Entry({
  review,
  build,
  children,
}: Review & { build: (f: Record<string, string>) => Plan; children: ReactNode }) {
  const [error, fail] = useState('');
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        try {
          const fields: Record<string, string> = {};
          new FormData(e.currentTarget).forEach((v, k) => {
            fields[k] = String(v).trim();
            if (String(v) && !fields[k]) throw new Error('أدخل قيمة غير فارغة.');
          });
          fail('');
          const plan = build(fields);
          if (
            plan.warning &&
            !(await confirmAction(plan.warning.message, {
              title: plan.warning.title,
              confirmLabel: plan.warning.confirmLabel,
              cancelLabel: 'مراجعة التاريخ',
              ...(plan.warning.tone ? { tone: plan.warning.tone } : {}),
            }))
          )
            return;
          review(plan);
        } catch (e) {
          fail(message(e));
        }
      }}
    >
      <div className="su-fields">{children}</div>
      {error && <Notice kind="error">{error}</Notice>}
      <Button type="submit">مراجعة العملية</Button>
    </form>
  );
}
export function Field({
  label,
  name,
  max = 80,
  optional = false,
  decimal = false,
  date = false,
  min,
  latest,
  initial,
}: {
  label: string;
  name: string;
  max?: number;
  optional?: boolean;
  decimal?: boolean;
  date?: boolean;
  min?: string;
  latest?: string;
  initial?: string;
}) {
  return (
    <label>
      {label}
      <input
        name={name}
        type={date ? 'date' : 'text'}
        required={!optional}
        maxLength={max}
        inputMode={decimal ? 'decimal' : undefined}
        dir="auto"
        min={min}
        max={latest}
        defaultValue={initial}
      />
    </label>
  );
}
function Pick({
  label,
  items,
  value,
  onChange,
}: {
  label: string;
  items: { id: string; name: string }[];
  value: string;
  onChange: (s: string) => void;
}) {
  return (
    <label>
      {label}
      <SelectField
        label={label}
        value={value}
        onChange={onChange}
        options={[
          { value: '', label: 'اختر من القائمة' },
          ...items.map((i) => ({ value: i.id, label: i.name })),
        ]}
      />
    </label>
  );
}
export function LineForm({
  branch,
  receipt,
  stock,
  review,
}: Review & { branch: string; receipt: Receipt; stock: Receiving }) {
  const [search, set] = useState(''),
    [rows, put] = useState<Product[]>(),
    [pid, select] = useState(''),
    [options, list] = useState<Unit[]>(),
    [uid, choose] = useState(''),
    [error, fail] = useState('');
  useEffect(() => {
    let live = true;
    fail('');
    const timer = setTimeout(
      () =>
        products(branch, search)
          .then((data) => {
            if (live) put(data);
          })
          .catch((e) => {
            if (live) fail(message(e));
          }),
      200,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [branch, search]);
  useEffect(() => {
    if (!pid) return;
    let live = true;
    fail('');
    units(pid, receipt.receivedAt)
      .then((data) => {
        if (live) {
          list(data);
          const only = data[0];
          if (data.length === 1 && only) choose(only.id);
        }
      })
      .catch((e) => {
        if (live) fail(message(e));
      });
    return () => {
      live = false;
    };
  }, [pid, receipt]);
  function reset(id: string) {
    select(id);
    list(undefined);
    choose('');
  }
  const p = rows?.find((x) => x.id === pid),
    u = options?.find((x) => x.id === uid);
  return (
    <>
      <SearchField
        label="بحث عن صنف"
        placeholder="ابحث بالاسم أو الرمز"
        value={search}
        onChange={(s) => {
          reset('');
          put(undefined);
          set(s);
        }}
      />
      {error ? (
        <Notice kind="error">{error}</Notice>
      ) : !rows ? (
        <Notice kind="loading">تحميل الأصناف…</Notice>
      ) : !rows.length ? (
        <Notice kind="empty">لا توجد أصناف مطابقة.</Notice>
      ) : (
        <>
          <Pick
            label="الصنف"
            items={rows.map((x) => ({ id: x.id, name: x.sku + ' · ' + x.name }))}
            value={pid}
            onChange={reset}
          />
          {rows.length === 100 && <small>أول 100 نتيجة، خصص البحث لعرض المزيد.</small>}
        </>
      )}
      {p && !options && !error && <Notice kind="loading">تحميل الوحدات…</Notice>}
      {p &&
        options &&
        (options.length ? (
          <Pick
            label="وحدة الشراء"
            items={options.map((x) => ({
              id: x.id,
              name: `${x.name} · ${x.toBaseNumerator}/${x.toBaseDenominator} أساس`,
            }))}
            value={uid}
            onChange={choose}
          />
        ) : (
          <Notice kind="empty">لا توجد وحدة شراء صالحة وقت الاستلام.</Notice>
        ))}
      {p && u && (
        <>
          <p>
            {policies[p.trackingPolicy]} ·{' '}
            {u.precisionPolicy === 'integer' ? 'الكمية عدد صحيح' : 'تُقبل الكسور القابلة للتحويل'}
          </p>
          <Entry
            key={uid}
            review={review}
            build={(f) => {
              const { body, accepted } = calculateLine(p, u, stock, receipt, f);
              const warning = shortExpiryWarning(p.name, body.batchNumber, body.expiryDate, stock);
              const plan = post(
                '/inventory/receipts/' + encodeURIComponent(receipt.id) + '/lines',
                body,
                `${p.sku} · ${p.name} · ${f.quantity} ${u.name} × ${f.cost} ${stock.currency.code}`,
                `الدفعة: ${f.batch || '—'} · الإنتاج: ${f.manufactured || '—'} · الانتهاء: ${f.expiry || '—'}`,
                `مقبول: ${accepted} أساس · ${stock.locations.find((l) => l.id === f.location)?.name} · مرفوض: ${body.rejectedQuantityBase}`,
                `تكلفة الأساس: ${amount(body.unitCostScaled, 6, stock.currency.code)} · إضافة نهائية للمسودة دون ترحيل المخزون`,
              );
              return warning ? { ...plan, warning } : plan;
            }}
          >
            <label>
              موقع التخزين
              <select name="location" required>
                {stock.locations.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.code} · {l.name}
                  </option>
                ))}
              </select>
            </label>
            <Field label="الكمية بوحدة الشراء" name="quantity" decimal />
            <Field label={'تكلفة وحدة الشراء · ' + stock.currency.code} name="cost" decimal />
            <Field
              name="batch"
              label="رقم الدفعة"
              max={128}
              optional={p.trackingPolicy === 'not_tracked'}
            />
            <Field
              name="manufactured"
              date
              label="تاريخ الإنتاج (اختياري)"
              optional
              latest={receipt.receivedAt.slice(0, 10)}
            />
            <Field
              name="expiry"
              label="تاريخ الانتهاء"
              date
              optional={p.trackingPolicy !== 'batch_expiry_required'}
            />
            {stock.quarantine ? (
              <Field name="rejected" label="المرفوض بوحدة الأساس" initial="0" decimal />
            ) : (
              <small>لا يوجد موقع حجر نشط؛ لا تستلم كميات مرفوضة.</small>
            )}
          </Entry>
        </>
      )}
    </>
  );
}
async function options(branch: string, kind: string, b: Bill | null) {
  if (kind === 'invoice') return { type: 'invoice' as const, ...(await invoiceOptions(branch)) };
  if (kind === 'payment') return { type: 'payment' as const, ...(await paymentOptions(branch)) };
  return { type: 'return' as const, ...(await returnOptions(branch, b!.id)) };
}
export function FinanceForm({
  branch,
  kind,
  bill: b,
  review,
}: Review & { branch: string; kind: 'invoice' | 'payment' | 'return'; bill: Bill | null }) {
  const [data, show] = useState<Awaited<ReturnType<typeof options>>>(),
    [error, fail] = useState(''),
    [id, pick] = useState(''),
    [supplier, select] = useState('');
  useEffect(() => {
    let live = true;
    options(branch, kind, b)
      .then((d) => {
        if (live) show(d);
      })
      .catch((e) => {
        if (live) fail(message(e));
      });
    return () => {
      live = false;
    };
  }, [branch, kind, b]);
  if (error) return <Notice kind="error">{error}</Notice>;
  if (!data) return <Notice kind="loading">تحميل الخيارات…</Notice>;
  if (data.type === 'invoice') {
    const { currency, suppliers } = data,
      receipts = data.receipts.filter((r) => BigInt(r.totalMinor) > 0n),
      r = receipts.find((x) => x.id === id),
      s = suppliers.find((x) => x.id === supplier),
      value = r && amount(r.totalMinor, currency.scale, currency.code);
    if (!receipts.length || !suppliers.length)
      return (
        <Notice kind="empty">تحتاج إلى مورد نشط وسند مورد مرحّل بقيمة موجبة لم تصدر له فاتورة.</Notice>
      );
    return (
      <>
        <Pick
          label="المورد"
          items={suppliers.map((s) => ({ id: s.id, name: s.code + ' · ' + s.name }))}
          value={supplier}
          onChange={select}
        />
        <Pick
          label="سند الاستلام"
          items={receipts.map((r) => ({
            id: r.id,
            name: r.receiptNumber + ' · ' + r.receivedAt.slice(0, 10),
          }))}
          value={id}
          onChange={pick}
        />
        {r && s && (
          <>
            <p>
              قيمة المقبول: <bdi>{value}</bdi> · البنود: {r.lineCount}
            </p>
            <Entry
              review={review}
              build={(f) => {
                if (f.due && f.due < (f.date ?? '')) throw new Error('الاستحقاق يسبق الفاتورة.');
                return post(
                  '/purchase-invoices',
                  {
                    supplierId: s.id,
                    goodsReceiptId: r.id,
                    invoiceNumber: f.number,
                    invoiceDate: f.date,
                    dueDate: f.due || null,
                    currencyCode: currency.code,
                  },
                  `${s.name} · سند ${r.receiptNumber} · فاتورة ${f.number}`,
                  `التاريخ ${f.date} · الاستحقاق ${f.due || 'غير محدد'}`,
                  `تسجيل ${value} في ذمم الموردين دون إعادة إضافة المخزون.`,
                );
              }}
            >
              <Field label="رقم الفاتورة" name="number" />
              <Field
                label="تاريخ الفاتورة"
                name="date"
                date
                initial={today()}
                min={r.receivedAt.slice(0, 10)}
                latest={today()}
              />
              <Field label="الاستحقاق (اختياري)" name="due" date optional />
            </Entry>
          </>
        )}
      </>
    );
  }
  if (!b) return null;
  if (data.type === 'payment') {
    const m = data.paymentMethods.find((x) => x.id === id);
    if (!data.paymentMethods.length) return <Notice kind="empty">لا توجد طريقة دفع نشطة.</Notice>;
    return (
      <>
        <Pick label="طريقة الدفع" items={data.paymentMethods} value={id} onChange={pick} />
        {m &&
          (m.requiresCashShift && !data.shifts.length ? (
            <Notice kind="empty">افتح وردية نقدية بحسابك أولًا.</Notice>
          ) : (
            <Entry
              key={id}
              review={review}
              build={(f) => {
                const pay = payment(b, f.amount ?? '');
                return post(
                  '/supplier-payments',
                  {
                    paymentMethodId: m.id,
                    ...pay,
                    externalReference: f.reference || null,
                    cashShiftId: f.shift || null,
                  },
                  `${m.name} · ${f.reference || data.shifts.find((x) => x.id === f.shift)?.name}`,
                  `دفعة ${format(b, pay.amountMinor)} · المتبقي المتوقع ${format(b, String(BigInt(b.outstanding_minor) - BigInt(pay.amountMinor)))}`,
                );
              }}
            >
              <Field label={'مبلغ الدفع · ' + b.currency_code} name="amount" decimal />
              {m.requiresCashShift && (
                <label>
                  ورديتي
                  <select name="shift" required>
                    {data.shifts.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {(m.requiresExternalReference || m.method_type === 'bank_transfer') && (
                <Field label="مرجع الدفع" name="reference" max={120} />
              )}
            </Entry>
          ))}
      </>
    );
  }
  const lines = data.lines.filter((l) => BigInt(l.returnable_quantity_base) > 0n),
    line = id ? lines[Number(id)] : null;
  if (!lines.length) return <Notice kind="empty">لا توجد كميات متاحة للإرجاع.</Notice>;
  return (
    <>
      <Pick
        label="الصنف والدفعة والموقع"
        items={lines.map((l, i) => ({
          id: String(i),
          name: `${l.product_name} · ${l.batch_number || l.sku} · ${l.location_code}`,
        }))}
        value={id}
        onChange={pick}
      />
      {line && (
        <>
          <p>
            المتاح: {line.returnable_quantity_base} أساس · الانتهاء: {line.expiry_date || '—'}
          </p>
          <Entry
            key={id}
            review={review}
            build={(f) => {
              const c = credit(b, line, f.quantity ?? '');
              return post(
                '/supplier-returns',
                {
                  invoiceId: b.id,
                  returnNumber: f.number,
                  returnDate: f.date,
                  reason: f.reason,
                  lines: c.lines,
                },
                `مرتجع ${f.number} · ${f.date} · ${f.reason}`,
                `${line.product_name} · ${line.batch_number || line.sku} · ${line.location_code}`,
                `خصم ${f.quantity} أساس من المخزون وتخفيض المستحق بمبلغ ${format(b, c.minor)}.`,
              );
            }}
          >
            <Field label="رقم المرتجع" name="number" />
            <Field
              name="date"
              label="تاريخ المرتجع"
              date
              initial={today()}
              min={b.invoice_date}
              latest={today()}
            />
            <Field label="الكمية بوحدة الأساس" name="quantity" decimal />
            <Field label="سبب الإرجاع" name="reason" max={500} />
          </Entry>
        </>
      )}
    </>
  );
}
