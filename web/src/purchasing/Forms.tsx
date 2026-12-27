import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { z } from 'zod';
import { Button, Notice, SelectField, SearchField } from '../ui/controls';
import { DialogActions, DialogCancel, DialogFrame } from '../ui/dialog';
import { writer } from '../command';
import { amount } from '../directory/model';
import { policies, taxonomy, type Product, type Taxonomy } from '../catalog/model';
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
const created = z.object({ id: z.string().min(1), code: z.string().optional(), name: z.string().min(1) });
/** Supplier created from the invoice form, without leaving the open document. */
function NewSupplier({
  branch,
  done,
  close,
}: {
  branch: string;
  done: (s: { id: string; code: string; name: string }) => void;
  close: () => void;
}) {
  const [busy, wait] = useState(false),
    [error, fail] = useState(''),
    [write] = useState(() => writer(branch));
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const f = new FormData(e.currentTarget),
      get = (k: string) => String(f.get(k) ?? '').trim();
    wait(true);
    fail('');
    try {
      const payload = await write({
        path: '/suppliers',
        method: 'POST',
        body: {
          code: get('code'),
          name: get('name'),
          phone: get('phone') || null,
          email: get('email') || null,
          taxNumber: get('taxNumber') || null,
          address: get('address') || null,
        },
      });
      const supplier = created.parse(
        (payload as { supplier?: unknown } | null)?.supplier ?? payload,
      );
      done({ id: supplier.id, code: supplier.code ?? '', name: supplier.name });
    } catch (cause) {
      fail(message(cause));
      wait(false);
    }
  }
  return createPortal(
    <DialogFrame title="مورد جديد" icon="building" busy={busy} onClose={close}>
      <form onSubmit={save}>
        <label>
          رمز المورد
          <input name="code" required maxLength={40} />
        </label>
        <label>
          اسم المورد
          <input name="name" required maxLength={160} autoFocus />
        </label>
        <label>
          الهاتف
          <input name="phone" type="tel" dir="ltr" maxLength={40} />
        </label>
        <label>
          البريد الإلكتروني
          <input name="email" type="email" maxLength={160} />
        </label>
        <label>
          الرقم الضريبي
          <input name="taxNumber" maxLength={80} />
        </label>
        <label>
          العنوان
          <input name="address" maxLength={300} />
        </label>
        {error && <Notice kind="error">{error}</Notice>}
        <DialogActions>
          <Button type="submit" disabled={busy} icon="check">
            {busy ? 'جارٍ الحفظ…' : 'حفظ واختيار المورد'}
          </Button>
          <DialogCancel disabled={busy} />
        </DialogActions>
      </form>
    </DialogFrame>,
    document.body,
  );
}
/** Product created from the receiving line, already effective at the receipt time. */
function NewProduct({
  branch,
  at,
  done,
  close,
}: {
  branch: string;
  at: string;
  done: (id: string) => void;
  close: () => void;
}) {
  const [busy, wait] = useState(false),
    [error, fail] = useState(''),
    [tax, setTax] = useState<Taxonomy>(),
    [write] = useState(() => writer(branch));
  useEffect(() => {
    let live = true;
    taxonomy()
      .then((result) => {
        if (live) setTax(result);
      })
      .catch((cause) => {
        if (live) fail(message(cause));
      });
    return () => {
      live = false;
    };
  }, []);
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy || !tax) return;
    const f = new FormData(e.currentTarget),
      get = (k: string) => String(f.get(k) ?? '').trim();
    wait(true);
    fail('');
    try {
      const payload = await write({
        path: '/catalog/products',
        method: 'POST',
        body: {
          sku: get('sku'),
          name: get('name'),
          baseUnitId: get('baseUnitId'),
          categoryId: get('categoryId') || null,
          trackingPolicy: get('trackingPolicy'),
          isSplittable: f.has('isSplittable'),
          requiresPrescription: f.has('requiresPrescription'),
          // The base unit starts with the open receipt so the line can be added now.
          effectiveAt: at,
        },
      });
      const product = created.parse(
        (payload as { product?: unknown } | null)?.product ?? payload,
      );
      done(product.id);
    } catch (cause) {
      fail(message(cause));
      wait(false);
    }
  }
  return createPortal(
    <DialogFrame title="صنف جديد" icon="catalog" busy={busy} onClose={close}>
      {!tax && !error ? (
        <Notice kind="loading">تحميل الوحدات والتصنيفات…</Notice>
      ) : (
        <form className="su-new-product-form" onSubmit={save}>
          <label>
            رمز الصنف SKU <span aria-hidden="true">*</span>
            <input aria-label="رمز الصنف SKU" name="sku" required maxLength={96} autoFocus />
          </label>
          <label>
            اسم الصنف <span aria-hidden="true">*</span>
            <input aria-label="اسم الصنف" name="name" required maxLength={256} />
          </label>
          <label>
            التصنيف
            <select name="categoryId">
              <option value="">دون تصنيف</option>
              {tax?.categories
                .filter((c) => c.isActive)
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} · {c.code}
                  </option>
                ))}
            </select>
          </label>
          <label>
            الوحدة الأساسية <span aria-hidden="true">*</span>
            <select aria-label="الوحدة الأساسية" name="baseUnitId" required defaultValue="">
              <option value="">اختر الوحدة</option>
              {tax?.units
                .filter((u) => u.isActive)
                .map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name} · {u.code}
                  </option>
                ))}
            </select>
          </label>
          <label>
            سياسة التتبع
            <select name="trackingPolicy" defaultValue="batch_expiry_required">
              {Object.entries(policies).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="check">
            <input type="checkbox" name="isSplittable" defaultChecked />
            قابل للتجزئة
          </label>
          <label className="check">
            <input type="checkbox" name="requiresPrescription" />
            يتطلب وصفة طبية
          </label>
          <small>
            يُضاف السعر من دليل الأصناف ليظهر الصنف في الكاشير. الصنف الجديد صالح من وقت استلام
            السند المفتوح.
          </small>
          {error && <Notice kind="error">{error}</Notice>}
          <DialogActions>
            <Button type="submit" disabled={busy || !tax} icon="check">
              {busy ? 'جارٍ الحفظ…' : 'حفظ واختيار الصنف'}
            </Button>
            <DialogCancel disabled={busy} />
          </DialogActions>
        </form>
      )}
    </DialogFrame>,
    document.body,
  );
}
export function Entry({
  review,
  build,
  children,
}: Review & { build: (f: Record<string, string>) => Plan; children: ReactNode }) {
  const [error, fail] = useState('');
  const [pending, setPending] = useState<Plan>();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      const fields: Record<string, string> = {};
      new FormData(event.currentTarget).forEach((v, k) => {
        fields[k] = String(v).trim();
        if (String(v) && !fields[k]) throw new Error('أدخل قيمة غير فارغة.');
      });
      fail('');
      const plan = build(fields);
      // A caution such as a short expiry is confirmed inside this dialog body,
      // never by a second modal: `dialog[open]` stays at one throughout.
      if (plan.warning) {
        setPending(plan);
        return;
      }
      review(plan);
    } catch (cause) {
      fail(message(cause));
    }
  }
  return (
    <>
      <form
        onSubmit={submit}
        onChange={() => {
          if (pending) setPending(undefined);
        }}
      >
        <div className="su-fields">{children}</div>
        {error && <Notice kind="error">{error}</Notice>}
        <Button type="submit">مراجعة العملية</Button>
      </form>
      {pending?.warning && (
        <section className="su-guard" role="alert" aria-label={pending.warning.title}>
          <strong>{pending.warning.title}</strong>
          <p>{pending.warning.message}</p>
          <div className="su-actions">
            <Button
              onClick={() => {
                const plan = pending;
                setPending(undefined);
                review(plan);
              }}
            >
              {pending.warning.confirmLabel}
            </Button>
            {/* An accidental Enter must review the date, never accept it. */}
            <Button className="quiet" autoFocus onClick={() => setPending(undefined)}>
              مراجعة التاريخ
            </Button>
          </div>
        </section>
      )}
    </>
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
  can = () => false,
}: Review & {
  branch: string;
  receipt: Receipt;
  stock: Receiving;
  can?: (p: string) => boolean;
}) {
  const [search, set] = useState(''),
    [rows, put] = useState<Product[]>(),
    [pid, select] = useState(''),
    [options, list] = useState<Unit[]>(),
    [uid, choose] = useState(''),
    [error, fail] = useState(''),
    [creating, create] = useState(false);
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
      {can('catalog.product.manage') && (
        <Button className="quiet" icon="plus" type="button" onClick={() => create(true)}>
          صنف جديد
        </Button>
      )}
      {creating && (
        <NewProduct
          branch={branch}
          at={receipt.receivedAt}
          close={() => create(false)}
          done={(id) => {
            create(false);
            fail('');
            set('');
            products(branch, '')
              .then((data) => {
                put(data);
                reset(id);
              })
              .catch((e) => fail(message(e)));
          }}
        />
      )}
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
  can = () => false,
}: Review & {
  branch: string;
  kind: 'invoice' | 'payment' | 'return';
  bill: Bill | null;
  can?: (p: string) => boolean;
}) {
  const [data, show] = useState<Awaited<ReturnType<typeof options>>>(),
    [error, fail] = useState(''),
    [id, pick] = useState(''),
    [supplier, select] = useState(''),
    [creating, create] = useState(false);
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
    if (!receipts.length)
      return (
        <Notice kind="empty">تحتاج إلى سند مورد مرحّل بقيمة موجبة لم تصدر له فاتورة.</Notice>
      );
    return (
      <>
        {!suppliers.length && (
          <Notice kind="empty">لا يوجد مورد نشط في الفرع. أضف موردًا للمتابعة.</Notice>
        )}
        {can('purchasing.supplier.manage') && (
          <Button className="quiet" icon="plus" type="button" onClick={() => create(true)}>
            مورد جديد
          </Button>
        )}
        {creating && (
          <NewSupplier
            branch={branch}
            close={() => create(false)}
            done={async (s) => {
              create(false);
              fail('');
              try {
                show(await options(branch, kind, b));
                select(s.id);
              } catch (e) {
                fail(message(e));
              }
            }}
          />
        )}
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
