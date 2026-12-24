import { useEffect, useState, type FormEvent } from 'react';
import { z } from 'zod';
import { Button, Notice } from '../ui/controls';
import { DialogActions, DialogCancel, DialogFrame } from '../ui/dialog';
import { useUnsavedGuard } from '../ui/unsaved';
import { confirmAction } from '../ui/confirm';
import { isRecord } from '../lib/errors';
import { currencyDisplay, formatCurrency } from '../lib/formatters';
import {
  type Access,
  type Change,
  type Category,
  type Unit,
  type Detail,
  type Taxonomy,
  policies,
  pathFor,
  message,
  writer,
  toMinor,
  readProduct,
} from './model';

export type Target =
  | { kind: 'products'; id?: string | undefined }
  | { kind: 'categories'; row?: Category | undefined }
  | { kind: 'units'; row?: Unit | undefined };
type Props = { access: Access; tax: Taxonomy; target: Target; close: () => void; saved: () => void };
const tabs = {
  view: 'التفاصيل',
  edit: 'البيانات',
  conversion: 'تحويل الوحدات',
  barcode: 'الباركود',
  price: 'التسعير',
  status: 'الحالة',
};
type Tab = keyof typeof tabs;
function Tracking({ value, locked = false }: { value?: string | undefined; locked?: boolean | undefined }) {
  return (
    <label>
      سياسة التتبع
      <select name="trackingPolicy" defaultValue={value} disabled={locked}>
        {Object.entries(policies).map(([key, label]) => (
          <option key={key} value={key}>
            {label}
          </option>
        ))}
      </select>
    </label>
  );
}
function choices(items: { id: string; name: string; code: string; isActive: boolean }[], keep?: string) {
  return items
    .filter((x) => x.isActive || x.id === keep)
    .map((x) => (
      <option key={x.id} value={x.id}>
        {x.name} · {x.code}
      </option>
    ));
}
function MasterFields({ target, tax, detail }: Pick<Props, 'target' | 'tax'> & { detail?: Detail | undefined }) {
  if (target.kind !== 'products')
    return (
      <>
        <label>
          الرمز
          <input
            name="code"
            required
            maxLength={64}
            defaultValue={target.row?.code}
            disabled={!!target.row}
          />
        </label>
        <label>
          الاسم
          <input name="name" required maxLength={128} defaultValue={target.row?.name} />
        </label>
        {target.kind === 'categories' ? (
          <>
            <label>
              التصنيف الأب
              <select name="parentId" disabled={!!target.row} defaultValue={target.row?.parentId ?? ''}>
                <option value="">تصنيف رئيسي</option>
                {choices(tax.categories, target.row?.parentId ?? undefined)}
              </select>
            </label>
            <Tracking value={target.row?.trackingPolicy} />
          </>
        ) : (
          <>
            <label>
              الرمز المختصر
              <input name="symbol" maxLength={24} defaultValue={target.row?.symbol ?? ''} />
            </label>
            <label>
              دقة الكمية
              <select
                name="precisionPolicy"
                disabled={!!target.row}
                defaultValue={target.row?.precisionPolicy}
              >
                <option value="integer">أعداد صحيحة</option>
                <option value="decimal">كسور مسموحة</option>
              </select>
            </label>
          </>
        )}
      </>
    );
  const p = detail?.product;
  return (
    <>
      <label>
        رمز الصنف SKU
        <input
          name="sku"
          required
          maxLength={96}
          disabled={p?.hasInventoryHistory}
          defaultValue={p?.sku}
        />
      </label>
      <label>
        اسم الصنف
        <input name="name" required maxLength={256} defaultValue={p?.name} />
      </label>
      <label>
        الاسم العلمي
        <input name="genericName" maxLength={256} defaultValue={p?.genericName ?? ''} />
      </label>
      <label>
        التصنيف
        <select name="categoryId" defaultValue={p?.categoryId ?? ''}>
          <option value="">دون تصنيف</option>
          {choices(tax.categories, p?.categoryId ?? undefined)}
        </select>
      </label>
      <label>
        الوحدة الأساسية
        <select name="baseUnitId" required disabled={!!p} defaultValue={p?.baseUnitId ?? ''}>
          <option value="">اختر الوحدة</option>
          {choices(tax.units, p?.baseUnitId)}
        </select>
      </label>
      <Tracking value={p?.trackingPolicy} locked={p?.hasInventoryHistory} />
      <label className="check">
        <input name="isSplittable" type="checkbox" defaultChecked={p?.isSplittable ?? true} />
        قابل للتجزئة
      </label>
      <label className="check">
        <input name="requiresPrescription" type="checkbox" defaultChecked={p?.requiresPrescription} />
        يتطلب وصفة طبية
      </label>
      {p && (
        <small>
          الوحدة الأساسية ثابتة. {p.hasInventoryHistory && 'الرمز والتتبع مقفلان لوجود سجل حركات.'}
        </small>
      )}
    </>
  );
}
function Summary({ detail: d, tax }: { detail: Detail; tax: Taxonomy }) {
  const p = d.product;
  return (
    <div className="cat-summary">
      <div className="cat-meta">
        <dl>
          <div><dt>رمز الصنف</dt><dd><bdi>{p.sku}</bdi></dd></div>
          <div><dt>الاسم العلمي</dt><dd><bdi>{p.genericName || 'لا يوجد اسم علمي'}</bdi></dd></div>
          <div><dt>التصنيف</dt><dd>{tax.categories.find((c) => c.id === p.categoryId)?.name || 'دون تصنيف'}</dd></div>
          <div><dt>التتبع</dt><dd>{policies[p.trackingPolicy]}</dd></div>
        </dl>
        <ul aria-label="خصائص الصنف">
          <li>{p.isSplittable ? 'قابل للتجزئة' : 'غير قابل للتجزئة'}</li>
          <li>{p.requiresPrescription ? 'بوصفة' : 'دون وصفة'}</li>
          <li>{p.isActive ? 'نشط' : 'مؤرشف'}</li>
        </ul>
      </div>
      <h3>الوحدات وإصدارات التحويل</h3>
      {d.units.map((u) => (
        <div key={u.id}>
          <span>
            {u.name} · إصدار {u.versionNo}
            <small>
              {u.validTo ? 'سابق' : `${u.canSell ? 'بيع ' : ''}${u.canPurchase ? 'شراء' : ''}`}
            </small>
          </span>
          <bdi>
            {u.toBaseNumerator}/{u.toBaseDenominator}
          </bdi>
        </div>
      ))}
      <h3>الباركود</h3>
      {!d.barcodes.length && <small>لا يوجد باركود مرتبط.</small>}
      {d.barcodes.map((b) => (
        <div key={b.id}>
          <span>
            {d.units.find((u) => u.id === b.productUnitId)?.name} {b.isPrimary && '· رئيسي'}
          </span>
          <bdi>{b.code}</bdi>
        </div>
      ))}
      <h3>الأسعار السارية</h3>
      {!d.prices.length && <small>لا يوجد سعر سارٍ.</small>}
      {d.prices.map((r, i) => (
        <div key={i}>
          <span>
            {r.unitName} · {r.source === 'branch' ? 'سعر الفرع' : 'سعر عام'}
          </span>
          <bdi>
            {formatCurrency(r.amountMinor, r.minorUnitScale, r.currencyCode)}
          </bdi>
        </div>
      ))}
      <h3>سعر الجملة للصيادلة الشركاء</h3>
      {!d.wholesalePrices.length && <small>لا يوجد سعر جملة سارٍ؛ لا يظهر الصنف لدى الشركاء.</small>}
      {d.wholesalePrices.map((r, i) => (
        <div key={i}>
          <span>{r.unitName} · جملة</span>
          <bdi>
            {formatCurrency(r.amountMinor, r.minorUnitScale, r.currencyCode)}
          </bdi>
        </div>
      ))}
    </div>
  );
}
export function Editor({ access, tax, target, close, saved }: Props) {
  const [id, setId] = useState(target.kind === 'products' ? target.id : target.row?.id);
  const [tab, setTab] = useState<Tab>(
    id && target.kind === 'products'
      ? 'view'
      : target.kind !== 'products' && target.row && !target.row.isActive
        ? 'status'
        : 'edit',
  );
  const [detail, setDetail] = useState<Detail>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [success, setSuccess] = useState(false);
  const [version, reload] = useState(0);
  const [write] = useState(() => writer(access.branchId));
  const guard = useUnsavedGuard();
  useEffect(() => {
    if (target.kind !== 'products' || !id) return;
    let current = true;
    readProduct(id, access.branchId)
      .then((result) => {
        if (current) setDetail(result);
      })
      .catch((e) => {
        if (current) setError(message(e));
      });
    return () => {
      current = false;
    };
  }, [id, version, access.branchId, target.kind]);
  const p = detail?.product;
  const row = target.kind === 'products' ? p : target.row;
  const name = target.kind === 'products' ? 'صنف' : target.kind === 'units' ? 'وحدة' : 'تصنيف';
  const loading = target.kind === 'products' && id && !detail;
  const allowed: Tab[] = [];
  if (detail) allowed.push('view');
  if (access.manage && (!id || row?.isActive)) allowed.push('edit');
  if (p?.isActive && access.manage) allowed.push('conversion', 'barcode');
  if (p?.isActive && access.price) allowed.push('price');
  if (row && access.manage && (target.kind !== 'products' || p?.canManageLifecycle))
    allowed.push('status');
  function build(form: FormData): Change {
    const get = (key: string) => String(form.get(key) ?? '').trim();
    const path = pathFor(target.kind, id);
    const body: Record<string, unknown> = {};
    if (tab === 'status')
      return { method: 'PATCH', path: path + '/status', body: { isActive: !row?.isActive } };
    if (tab === 'edit') {
      for (const [key, value] of form.entries()) body[key] = String(value).trim() || null;
      if (target.kind === 'products') {
        body.isSplittable = form.has('isSplittable');
        body.requiresPrescription = form.has('requiresPrescription');
      }
      return { method: id ? 'PATCH' : 'POST', path, body };
    }
    const productUnitId = get('productUnitId');
    if (tab === 'price') {
      const currencyCode = get('currencyCode');
      const currency = detail?.currencies.find((c) => c.code === currencyCode);
      if (!currency) throw new Error('اختر العملة.');
      const scope = get('scope');
      if (scope === 'wholesale') {
        return {
          path: path + '/wholesale-prices',
          method: 'POST',
          timed: true,
          body: {
            productUnitId,
            currencyCode,
            amountMinor: toMinor(get('amount'), currency.minorUnitScale),
          },
        };
      }
      const prefix = scope === 'branch' ? '/branches/' + encodeURIComponent(access.branchId) : '';
      return {
        path: prefix + path + '/prices',
        method: 'POST',
        timed: true,
        body: {
          productUnitId,
          currencyCode,
          amountMinor: toMinor(get('amount'), currency.minorUnitScale),
        },
      };
    }
    if (tab === 'barcode')
      return {
        path: path + '/barcodes',
        method: 'POST',
        timed: true,
        body: { productUnitId, code: get('code'), isPrimary: form.has('isPrimary') },
      };
    if (!form.has('canSell') && !form.has('canPurchase'))
      throw new Error('اختر البيع أو الشراء على الأقل.');
    return {
      path: path + '/units',
      method: 'POST',
      timed: true,
      body: {
        unitId: get('unitId'),
        numerator: get('numerator'),
        denominator: get('denominator'),
        canSell: form.has('canSell'),
        canPurchase: form.has('canPurchase'),
      },
    };
  }
  /** Old and new price for the same unit and scope, with the percentage gap. */
  function priceChange(form: FormData): string | undefined {
    const get = (key: string) => String(form.get(key) ?? '').trim();
    const unit = detail?.units.find((u) => u.id === get('productUnitId'));
    const currency = detail?.currencies.find((c) => c.code === get('currencyCode'));
    if (!unit || !currency) return undefined;
    const amount = toMinor(get('amount'), currency.minorUnitScale);
    const scope = get('scope');
    const old =
      scope === 'wholesale'
        ? detail?.wholesalePrices.find(
            (p) => p.unitName === unit.name && p.currencyCode === currency.code,
          )
        : detail?.prices.find(
            (p) =>
              p.unitName === unit.name &&
              p.currencyCode === currency.code &&
              p.source === (scope === 'branch' ? 'branch' : 'global'),
          );
    if (!old || old.amountMinor === amount) return undefined;
    const before = BigInt(old.amountMinor),
      after = BigInt(amount),
      percent = before ? Number(((after - before) * 10000n) / before) / 100 : 0;
    const label = (v: string) => formatCurrency(v, currency.minorUnitScale, currency.code);
    return (
      `سيتغيّر سعر «${unit.name}» بالعملة ${currencyDisplay(currency.code)} من ${label(old.amountMinor)} إلى ${label(amount)} ` +
      `(${percent > 0 ? '+' : ''}${percent.toFixed(1)}%). ` +
      (scope === 'global'
        ? 'السعر العام يطبق على كل الفروع التي لا تضع سعرًا خاصًا بها.'
        : scope === 'wholesale'
          ? 'هذا سعر الجملة للصيادلة الشركاء.'
          : 'هذا سعر الفرع الحالي.')
    );
  }
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy || !allowed.includes(tab)) return;
    setError('');
    const form = new FormData(e.currentTarget);
    try {
      if (tab === 'price') {
        const change = priceChange(form);
        if (
          change &&
          !(await confirmAction(change, {
            title: 'مقارنة السعر القديم بالجديد',
            confirmLabel: 'تأكيد السعر الجديد',
            cancelLabel: 'مراجعة السعر',
            tone: 'warning',
          }))
        )
          return;
      }
      if (tab === 'status' && row?.isActive) {
        const product = target.kind === 'products' ? 'الصنف' : target.kind === 'units' ? 'الوحدة' : 'التصنيف';
        if (
          !(await confirmAction(
            `ستُؤرشف «${row.name}» (${product}) ولن تظهر في المتاجر أو تُستخدم في عمليات جديدة. تبقى المستندات السابقة محفوظة.`,
            {
              title: 'أرشفة ' + product,
              confirmLabel: 'أرشفة ' + product,
              cancelLabel: 'الإبقاء نشطًا',
              destructive: true,
            },
          ))
        )
          return;
      }
      if (tab === 'barcode') {
        const code = String(form.get('code') ?? '').trim();
        const previous = detail?.barcodes.find((b) => b.code === code);
        if (
          previous &&
          !(await confirmAction(
            `الباركود ${code} مرتبط حاليًا بـ «${detail?.units.find((u) => u.id === previous.productUnitId)?.name ?? 'وحدة أخرى'}». ` +
              'سيُنقل الربط إلى الوحدة المختارة، وسيتوقف البحث بالباركود عن الوحدة السابقة.',
            {
              title: 'استبدال ربط الباركود',
              confirmLabel: 'نقل الربط',
              cancelLabel: 'إلغاء',
              tone: 'warning',
            },
          ))
        )
          return;
      }
      setBusy(true);
      const payload = await write(build(form));
      const result = isRecord(payload) ? payload : {};
      guard.reset();
      saved();
      if (target.kind !== 'products') return close();
      const created = isRecord(result.product) ? result.product : {};
      setId(id ?? z.string().parse(created.id));
      setTab('view');
      setSuccess(true);
      setDetail(undefined);
      reload((n) => n + 1);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <DialogFrame
      className="cat-dialog"
      title={row?.name ?? (id ? 'بيانات الصنف' : 'إضافة ' + name)}
      icon="catalog"
      busy={busy}
      dismissible={tab === 'view'}
      guard={guard}
      scrollKey={version}
      onClose={close}
    >
      {success && <Notice kind="success">تم الحفظ بنجاح.</Notice>}
      {loading ? (
        error ? (
          <Notice kind="error">{error}</Notice>
        ) : (
          <Notice kind="loading">تحميل الصنف…</Notice>
        )
      ) : (
        <>
          {allowed.length > 1 && (
            <div className="cat-dialog-tabs">
              <div className="cat-tabs" role="group" aria-label="أقسام الصنف">
                {allowed.map((key) => (
                  <button
                    disabled={busy}
                    aria-pressed={tab === key}
                    key={key}
                    onClick={async () => {
                      if (key === tab || !(await guard.leave())) return;
                      setTab(key);
                      setError('');
                      setSuccess(false);
                    }}
                  >
                    {tabs[key]}
                  </button>
                ))}
              </div>
              <p className="cat-tabs-hint">اسحب لعرض بقية الأقسام ←</p>
            </div>
          )}
          {tab === 'view' && detail ? (
            <Summary detail={detail} tax={tax} />
          ) : (
            <form key={tab} onSubmit={submit}>
              <fieldset disabled={busy}>
                {tab === 'edit' && <MasterFields target={target} tax={tax} detail={detail} />}
                {tab === 'conversion' && (
                  <>
                    <label>
                      الوحدة
                      <select required name="unitId">
                        <option value="">اختر الوحدة</option>
                        {choices(tax.units)}
                      </select>
                    </label>
                    <small>
                      تساوي الوحدة الجديدة البسط ÷ المقام من الوحدة الأساسية. سيُحفظ إصدار جديد.
                    </small>
                    {['numerator', 'denominator'].map((key) => (
                      <label key={key}>
                        {key === 'numerator' ? 'البسط' : 'المقام'}
                        <input
                          required
                          name={key}
                          inputMode="numeric"
                          pattern="[1-9][0-9]*"
                          maxLength={19}
                          defaultValue="1"
                        />
                      </label>
                    ))}
                    <label className="check">
                      <input type="checkbox" name="canPurchase" defaultChecked />
                      شراء
                    </label>
                    <label className="check">
                      <input type="checkbox" name="canSell" defaultChecked />
                      بيع
                    </label>
                  </>
                )}
                {(tab === 'barcode' || tab === 'price') && (
                  <label>
                    وحدة الصنف
                    <select required name="productUnitId">
                      {detail?.units
                        .filter((u) => !u.validTo)
                        .map((u) => (
                          <option key={u.id} value={u.id}>
                            {u.name} · {u.versionNo}
                          </option>
                        ))}
                    </select>
                  </label>
                )}
                {tab === 'barcode' && (
                  <>
                    <label>
                      رمز الباركود
                      <input name="code" required maxLength={128} />
                    </label>
                    <label className="check">
                      <input name="isPrimary" type="checkbox" />
                      باركود رئيسي
                    </label>
                    <label className="check">
                      <input type="checkbox" required />
                      أوافق على استبدال الربط السابق لهذا الباركود إن وُجد.
                    </label>
                  </>
                )}
                {tab === 'price' && (
                  <>
                    <label>
                      نطاق السعر
                      <select name="scope">
                        <option value="branch">{access.branchName}</option>
                        <option value="global">سعر عام لجميع الفروع</option>
                        <option value="wholesale">سعر الجملة للصيادلة الشركاء</option>
                      </select>
                    </label>
                    <label>
                      العملة
                      <select required name="currencyCode" defaultValue="YER">
                        {detail?.currencies.map((c) => (
                          <option key={c.code} value={c.code}>
                            {c.name} ({currencyDisplay(c.code)}) · {c.minorUnitScale} منازل
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      السعر بالعملة المحددة
                      <input
                        name="amount"
                        inputMode="decimal"
                        required
                        maxLength={30}
                        placeholder="125.50"
                      />
                    </label>
                    <small>
                      يسري السعر عند الحفظ. سعر الفرع له الأولوية على السعر العام، وسعر الجملة منفصل
                      عن أسعار التجزئة ولا يظهر إلا للصيادلة الشركاء المعتمدين.
                    </small>
                  </>
                )}
                {tab === 'status' && (
                  <label className="check full">
                    <input type="checkbox" required />
                    أؤكد {row?.isActive ? 'إيقاف' : 'إعادة تفعيل'} {row?.name} في الدليل المشترك.
                    {p?.isActive && ' ستؤدي الأرشفة إلى إخفائه من المتاجر.'}
                  </label>
                )}
              </fieldset>
              {error && <Notice kind="error">{error}</Notice>}
              <DialogActions>
                <Button
                  type="submit"
                  className={tab === 'status' && row?.isActive ? 'negative' : ''}
                  disabled={busy}
                  icon="check"
                >
                  {busy
                    ? 'جارٍ الحفظ…'
                    : tab === 'status'
                      ? row?.isActive
                        ? p
                          ? 'أرشفة الصنف'
                          : 'إيقاف'
                        : 'إعادة تفعيل'
                      : 'حفظ'}
                </Button>
                <DialogCancel disabled={busy} initialFocus={tab === 'status' && !!row?.isActive} />
              </DialogActions>
            </form>
          )}
        </>
      )}
    </DialogFrame>
  );
}
