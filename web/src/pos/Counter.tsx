import { confirmAction } from '../ui/confirm';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Button, Icon, Notice, SearchField } from '../ui/controls';
import { CheckoutLayout } from '../ui/layouts';
import { DialogActions } from '../ui/dialog';
import { useUnsavedChanges } from '../ui/unsaved';
import { Modal, useCommand } from './shared';
import {
  barcode,
  cartTotal,
  catalog,
  choose,
  draft,
  format,
  message,
  money,
  quantity,
  readCustomers,
  createCustomer,
  type Context,
  type Customer,
  type Row,
} from './model';
import type { Product } from '../catalog/model';
import { getErrorMessage, isApiError } from '../lib/errors';
import { BatchLine, ExpiryAlert, ExpiryChip, RxBadge, StockAlert, StockBadge } from './StockInfo';
import { isRx, knownPrice } from './memo';
import {
  count,
  demand,
  fit,
  inUnit,
  issued,
  lowStock,
  nearExpiry,
  shortages,
  useStock,
  type Expiring,
  type Shortage,
} from './stock';
import { cartKey, clearCart, markCartPending, readCart, saveCart } from './cart-storage';
function Accounts({
  branch,
  canCreate,
  select,
  close,
}: {
  branch: string;
  canCreate: boolean;
  select: (c: Customer, created?: string) => void;
  close: () => void;
}) {
  const [q, set] = useState(''),
    [results, show] = useState<Customer[]>(),
    [error, fail] = useState(''),
    [creating, create] = useState(false),
    [busy, wait] = useState(false);
  useEffect(() => {
    if (creating) return;
    let live = true;
    show(undefined);
    fail('');
    if (q.trim().length < 2) return;
    const timer = setTimeout(
      () =>
        readCustomers(branch, q)
          .then((d) => {
            if (live) show(d.customers);
          })
          .catch((e) => {
            if (live) fail(message(e));
          }),
      250,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [branch, q, creating]);
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const values = new FormData(e.currentTarget);
    const name = String(values.get('displayName') ?? '').trim(),
      phone = String(values.get('phone') ?? '').trim(),
      note = String(values.get('verificationNote') ?? '').trim();
    wait(true);
    fail('');
    try {
      const customerId = await createCustomer(branch, name, phone, note);
      let account: Customer | undefined;
      try {
        account = (await readCustomers(branch, '', customerId)).customers[0];
      } catch {
        // The customer is saved; selecting it must not depend on reading an account.
      }
      select(
        account ?? {
          id: customerId,
          name,
          lastFour: phone.replace(/\D/g, '').slice(-4) || null,
          available: '0',
          currency: 'YER',
          scale: 2,
        },
        name,
      );
    } catch (cause) {
      fail(message(cause));
      wait(false);
    }
  }
  return (
    <Modal
      title={creating ? 'عميل جديد' : 'حساب العميل'}
      dismissible
      close={close}
      footer={
        <DialogActions>
          {creating ? (
            <>
              <Button type="submit" form="till-customer-create" icon="user" disabled={busy}>
                {busy ? 'جارٍ الإنشاء…' : 'إنشاء واختيار العميل'}
              </Button>
              <Button
                className="quiet"
                type="button"
                disabled={busy}
                onClick={() => {
                  create(false);
                  fail('');
                }}
              >
                رجوع للبحث
              </Button>
            </>
          ) : canCreate ? (
            <Button className="quiet" icon="plus" onClick={() => create(true)}>
              عميل جديد
            </Button>
          ) : null}
        </DialogActions>
      }
    >
      {creating ? (
        <form id="till-customer-create" onSubmit={(e) => void save(e)}>
          <label>
            الاسم الكامل
            <input name="displayName" required maxLength={160} autoFocus />
          </label>
          <label>
            رقم الهاتف
            <input name="phone" required type="tel" dir="ltr" maxLength={40} />
          </label>
          <label>
            ملاحظة التحقق الحضوري
            <input name="verificationNote" required minLength={8} maxLength={500} />
          </label>
          <small>
            يُنشأ الحساب بحالة بانتظار التفعيل. لا يتوفر الآجل حتى يفتح المسؤول حساب ائتمان
            للعميل، ويمكن إتمام البيع نقدًا الآن.
          </small>
          {error && <Notice kind="error">{error}</Notice>}
        </form>
      ) : (
        <>
          <SearchField label="اسم العميل" value={q} onChange={set} />
          <small>اكتب حرفين على الأقل. تظهر أول 20 مطابقة لحسابات الائتمان النشطة.</small>
          {error ? (
            <Notice kind="error">{error}</Notice>
          ) : results?.length === 0 ? (
            <Notice kind="empty">لا يوجد حساب مطابق.</Notice>
          ) : (
            results?.map((c) => (
              <button className="till-option" key={c.id} onClick={() => select(c)}>
                <span>
                  {c.name} · {c.lastFour}
                </span>
                <bdi>{format(c, c.available)}</bdi>
              </button>
            ))
          )}
        </>
      )}
    </Modal>
  );
}
export function Counter({
  ctx,
  open,
  viewing = '',
}: {
  ctx: Context;
  open: (id: string) => void;
  /** The open document; availability is read again once it closes. */
  viewing?: string;
}) {
  const { branch, permissions, viewerId } = ctx;
  const [query, set] = useState(''),
    [stack, pages] = useState<string[]>([]),
    [products, show] = useState<Product[]>(),
    [catalogError, warn] = useState(''),
    [options, list] = useState<Row[]>(),
    [lookup, working] = useState(false),
    [rows, cart] = useState<Row[]>([]),
    [customer, assign] = useState<Customer | null>(null),
    [customerNote, noteCustomer] = useState(''),
    [accounts, pick] = useState(false),
    [batchesFor, inspectBatches] = useState<string>(),
    [mobile, toggle] = useState(false),
    [version, reload] = useState(0),
    [restore, setRestore] = useState<'loading' | 'ready' | 'uncertain' | 'error' | 'conflict'>('loading'),
    [restoreMessage, setRestoreMessage] = useState(''),
    [storageError, setStorageError] = useState(false),
    [alert, warnStock] = useState<Shortage[]>(),
    /** A 409 INSUFFICIENT_STOCK reply, kept apart from client-side checks. */
    [serverText, setServerText] = useState(''),
    /** Near-expiry batches waiting for the cashier's acknowledgement. */
    [pendingExpiry, askExpiry] = useState<Expiring[]>(),
    [checking, check] = useState(false);
  const input = useRef<HTMLInputElement>(null),
    { send, busy: saving, error, fail } = useCommand(branch),
    busy = saving || checking;
  const shown = (products ?? []).slice(0, 16);
  const { stock, failed: stockFailed, refresh } = useStock(
    branch,
    permissions.includes('sales.sale.create'),
    [...shown, ...rows.map((r) => ({ id: r.productId }))].map((p) => p.id),
    viewing,
  );
  useEffect(() => {
    function onShortcut(event: KeyboardEvent) {
      if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
      if (event.key !== 'F1' && event.key !== 'F2' && event.key !== 'F4') return;
      // A print dialog or any open modal owns the keyboard until it closes.
      const modalOpen = Boolean(options || accounts || alert || pendingExpiry || batchesFor);
      if (busy || lookup || restore !== 'ready' || modalOpen) return;
      if (event.key === 'F4') {
        if (!rows.length || storageError) return;
        event.preventDefault();
        // Same guarded path as the button: re-reads stock, then saves.
        void save();
        return;
      }
      event.preventDefault();
      input.current?.focus();
      if (event.key === 'F2') input.current?.select();
    }
    window.addEventListener('keydown', onShortcut);
    return () => window.removeEventListener('keydown', onShortcut);
  }, [accounts, alert, batchesFor, busy, lookup, options, pendingExpiry, restore, rows, storageError]);
  useEffect(() => {
    let live = true;
    async function recover() {
      try {
        const saved = readCart(viewerId, branch);
        if (!saved) { if (live) setRestore('ready'); return; }
        if (saved.state === 'pending') { if (live) setRestore('uncertain'); return; }
        const seen = new Set<string>();
        const restored: Row[] = [];
        for (const item of saved.items) {
          if (seen.has(item.productUnitId)) throw new Error('تحتوي السلة المحفوظة على وحدة مكررة.');
          seen.add(item.productUnitId);
          const choices = await choose(branch, item.productId, item.productUnitId);
          const match = choices.find((choice) => choice.productUnitId === item.productUnitId);
          if (!match) throw new Error('لم تعد وحدة البيع متاحة.');
          restored.push({ ...match, quantity: item.quantity });
        }
        if (live) { cart(restored); setRestore('ready'); }
      } catch {
        if (live) { setRestoreMessage('تعذّرت مراجعة السلة المحفوظة مع الخادم. تحقق من الاتصال أو راجع السجل قبل حذفها.'); setRestore('error'); }
      }
    }
    void recover();
    return () => { live = false; };
  }, [viewerId, branch]);
  useEffect(() => {
    if (restore !== 'ready' || saving) return;
    try { saveCart(viewerId, branch, rows); setStorageError(false); }
    catch { setStorageError(true); }
  }, [viewerId, branch, rows, restore, saving]);
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === cartKey(viewerId, branch)) setRestore('conflict');
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [viewerId, branch]);
  // Do not silently discard an unsubmitted basket on an in-app link, branch switch or reload.
  useUnsavedChanges(rows.length > 0 || busy, {
    title: 'مغادرة الكاشير',
    message: 'توجد سلة غير محفوظة أو عملية جارية. هل تريد مغادرة الكاشير؟',
    confirmLabel: 'مغادرة',
    cancelLabel: 'البقاء في الكاشير',
  });
  const canCredit = ['customer.account.read', 'finance.invoice.read', 'finance.invoice.issue'].every(
    (p) => permissions.includes(p),
  );
  useEffect(() => {
    let live = true;
    show(undefined);
    warn('');
    const timer = setTimeout(
      () =>
        catalog(branch, query, stack.at(-1) ?? '')
          .then((d) => {
            if (live) show(d.products);
          })
          .catch((e) => {
            if (live) warn(message(e));
          }),
      query ? 230 : 0,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [branch, query, stack, version]);
  if (restore === 'loading') return <Notice kind="loading">جارٍ التحقق من السلة المحفوظة…</Notice>;
  if (restore === 'conflict') return <Notice kind="error">تغيّرت السلة في تبويب آخر. أغلق أحد التبويبين ثم أعد تحميل الصفحة.</Notice>;
  if (restore === 'error' || restore === 'uncertain') return <section className="panel">
    <Notice kind="error">{restore === 'uncertain' ? 'قد تكون مسودة البيع قد حُفظت. راجع سجل المبيعات قبل بدء سلة جديدة لتجنب التكرار.' : restoreMessage}</Notice>
    <Button className="quiet" onClick={async () => {
      if (!(await confirmAction('هل راجعت سجل المبيعات وتريد حذف حالة السلة المحفوظة؟', {
        title: 'بدء سلة جديدة',
        confirmLabel: 'حذف حالة السلة',
        destructive: true,
      }))) return;
      try { clearCart(viewerId, branch); cart([]); setRestore('ready'); }
      catch { setRestoreMessage('تعذّر الوصول للتخزين المحلي.'); setRestore('error'); }
    }}>راجعت السجل، بدء سلة جديدة</Button>
  </section>;
  async function find(id?: string) {
    if (lookup || busy) return;
    working(true);
    fail('');
    try {
      const scan = id ? null : await barcode(query.trim());
      if (!scan && !id) {
        pages([]);
        return;
      }
      const productId = id ?? scan!.product.id;
      const [choices, fresh] = await Promise.all([
        choose(branch, productId, scan?.productUnit.id),
        refresh([productId]),
      ]);
      const known = fresh?.get(productId),
        first = choices[0];
      if (known && first && !BigInt(known.availableBase)) {
        warnStock([
          { productId, name: first.name, unitName: first.unitName, requested: 1n, available: 0n },
        ]);
        return;
      }
      // A single sale unit needs no decision: add it straight to the basket.
      if (choices.length === 1 && choices[0]) add(choices[0]);
      else list(choices);
    } catch (e) {
      fail(message(e));
    } finally {
      working(false);
    }
  }
  function update(id: string, q: string) {
    fail('');
    cart(rows.map((r) => (r.productUnitId === id ? { ...r, quantity: q } : r)));
  }
  /** Refuse a basket that asks for more of this product than can be sold. */
  function exceeds(next: Row[], productId: string) {
    const short = shortages(next, stock).filter((s) => s.productId === productId);
    if (short.length) warnStock(short);
    return short.length > 0;
  }
  function adjust(r: Row, n: number) {
    try {
      const q = BigInt(quantity(r.quantity || '0')) + BigInt(n),
        next = String(q < 1n ? 1n : q);
      if (
        n > 0 &&
        exceeds(
          rows.map((x) => (x === r ? { ...r, quantity: next } : x)),
          r.productId,
        )
      )
        return;
      update(r.productUnitId, next);
    } catch {
      fail('أدخل كمية صحيحة.');
    }
  }
  function add(item: Row) {
    const old = rows.find((r) => r.productUnitId === item.productUnitId);
    list(undefined);
    if (old) {
      if (item.amountMinor !== old.amountMinor) {
        fail('تغيّر السعر. احذف البند وأعد إضافته.');
        return;
      }
      adjust(old, 1);
    } else if (rows.length >= 100) fail('الحد الأقصى 100 بند.');
    else if (!exceeds([...rows, item], item.productId)) cart([...rows, item]);
    input.current?.select();
  }
  /** Create the draft after the stock and expiry checks have passed. */
  function submit() {
    let command;
    try { command = draft(rows, customer); markCartPending(viewerId, branch); }
    catch (e) { fail(message(e)); return; }
    void send(
      () => command,
      'sale',
      (id) => {
        try { clearCart(viewerId, branch); } catch { setRestore('uncertain'); }
        cart([]);
        assign(null);
        toggle(false);
        change('');
        open(id);
      },
      (failure) => {
        // A documented 4xx means no draft was created: keep the basket so the
        // cashier can correct the quantity instead of retyping the whole sale.
        if (
          isApiError(failure) &&
          failure.status >= 400 &&
          failure.status < 500 &&
          failure.code !== 'BRANCH_CHANGED'
        ) {
          try { saveCart(viewerId, branch, rows); } catch { setStorageError(true); }
          if (failure.code === 'INSUFFICIENT_STOCK') {
            // The server names the item and both quantities; show it in the
            // same alert the till uses for its own checks.
            setServerText(
              getErrorMessage(
                failure,
                'لا يتوفر مخزون صالح يكفي لترحيل البيع. عدّل الكميات ثم أعد المحاولة.',
              ),
            );
            void refresh(rows.map((r) => r.productId));
          }
          return;
        }
        // The result is unknown: never risk a duplicate sale.
        cart([]);
        assign(null);
        setRestore('uncertain');
      },
    );
  }
  async function save() {
    // Read stock again: another till may have sold the item since it was added.
    check(true);
    const fresh = await refresh(rows.map((r) => r.productId));
    check(false);
    const short = fresh ? shortages(rows, fresh) : [];
    if (short.length) {
      warnStock(short);
      return;
    }
    // Near-expiry batches need the cashier's acknowledgement first.
    const soon = fresh ? nearExpiry(rows, fresh) : [];
    if (soon.length) {
      askExpiry(soon);
      return;
    }
    submit();
  }
  const short = shortages(rows, stock);
  const low = lowStock(rows, stock);
  const expiring = nearExpiry(rows, stock).length > 0;
  let value = '0';
  try {
    value = cartTotal(rows);
  } catch {
    value = '';
  }
  const total = value ? money(value, rows[0]?.minorUnitScale ?? 2, 'YER') : 'تحقق من الكمية';
  const change = (s: string) => {
    set(s);
    pages([]);
    fail('');
  };
  const search = (
    <div className="panel till-search">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          find();
        }}
      >
        <label className="ui-search">
          <Icon name="search" />
          <input
            ref={input}
            value={query}
            disabled={lookup || busy}
            type="search"
            maxLength={128}
            aria-label="بحث عن صنف"
            placeholder="اسم الصنف، الرمز أو الباركود"
            onChange={(e) => change(e.target.value)}
          />
        </label>
        <Button type="submit" disabled={lookup || busy}>
          بحث
        </Button>
      </form>
      <div className="till-head">
        <h2>دليل البيع</h2>
        <small>امسح الباركود ثم اضغط Enter</small>
      </div>
      <details className="till-shortcuts">
        <summary>اختصارات لوحة المفاتيح</summary>
        <dl>
          <div><dt><kbd>F1</kbd></dt><dd>التركيز على حقل البحث</dd></div>
          <div><dt><kbd>F2</kbd></dt><dd>تحديد نص البحث</dd></div>
          <div><dt><kbd>F4</kbd></dt><dd>إتمام البيع (حفظ المسودة ومراجعتها)</dd></div>
          <div><dt><kbd>F9</kbd></dt><dd>طباعة الفاتورة المفتوحة</dd></div>
        </dl>
      </details>
      {catalogError ? (
        <Notice kind="error">
          {catalogError}
          <Button onClick={() => reload((v) => v + 1)}>تحديث</Button>
        </Notice>
      ) : lookup || !products ? (
        <Notice kind="loading">تحميل الأصناف…</Notice>
      ) : !products.length ? (
        <Notice kind="empty">لا توجد أصناف مطابقة.</Notice>
      ) : (
        <div className="till-products">
          {shown.map((p) => {
            // A price appears only when an existing request already taught it to us;
            // the grid never calls the server per card.
            const price = knownPrice(p.id);
            return (
              <button
                key={p.id}
                disabled={busy || p.requiresPrescription || !p.isActive}
                onClick={() => find(p.id)}
              >
                <span>
                  <Icon name={p.requiresPrescription ? 'prescription' : 'pill'} />
                  <bdi>{p.sku}</bdi>
                  {!p.requiresPrescription && <Icon name="plus" />}
                </span>
                <strong>{p.name}</strong>
                {p.requiresPrescription ? <RxBadge /> : <small>{p.genericName}</small>}
                {price && (
                  <small className="till-price">
                    <bdi>{money(price.amountMinor, price.minorUnitScale, price.currencyCode)}</bdi>
                  </small>
                )}
                <StockBadge stock={stock.get(p.id)} />
              </button>
            );
          })}
        </div>
      )}
      {stockFailed && (
        <small role="status">تعذّرت قراءة الكميات المتاحة. سيتحقق الخادم من المخزون عند الترحيل.</small>
      )}
      <div className="ui-pages">
        <Button className="quiet" disabled={!stack.length} onClick={() => pages(stack.slice(0, -1))}>
          السابق
        </Button>
        <small>صفحة {stack.length + 1}</small>
        <Button
          className="quiet"
          disabled={!products || products.length < 17}
          onClick={() => products && pages([...stack, products[15]?.sku ?? ''])}
        >
          التالي
        </Button>
      </div>
    </div>
  );
  const basket = (
    <div className="panel till-basket">
      <div className="till-basket-head">
        <div className="till-head">
          <h2>
            <Icon name="cart" /> سلة البيع ({rows.length})
          </h2>
          {!!rows.length && (
            <Button
              className="quiet"
              disabled={busy}
              onClick={async () => {
                if (await confirmAction('تفريغ السلة الحالية؟', {
                  title: 'تفريغ سلة البيع',
                  confirmLabel: 'تفريغ السلة',
                  destructive: true,
                })) {
                  cart([]);
                  assign(null);
                  fail('');
                }
              }}
            >
              تفريغ
            </Button>
          )}
        </div>
      </div>
      {low.length > 0 && (
        <div className="till-low-stock" role="status">
          <Icon name="warning" />
          <div>
            <strong>تنبيه مخزون منخفض: {low.length === 1 ? low[0]!.name : low.length + ' أصناف'}</strong>
            <small>
              {low
                .map((item) => `${item.name} · المتاح ${count(item.available, item.unitName)} · الحد الأدنى ${count(item.threshold, item.unitName)}`)
                .join(' — ')}
              {' · '}أعد طلب الصنف قبل نفاده.
            </small>
          </div>
        </div>
      )}
      <div className="till-basket-lines">
        {rows.length ? (
          rows.map((r) => {
            const known = stock.get(r.productId),
              most = known ? inUnit(BigInt(known.availableBase), r) : null,
              over = short.some((s) => s.productId === r.productId);
            return (
              <article key={r.productUnitId}>
                <div className="till-head">
                  <strong>{r.name}</strong>
                  <div className="till-row-actions">
                    <Button
                      aria-label={'دفعات ' + r.name}
                      className="quiet"
                      disabled={busy}
                      onClick={() => inspectBatches(r.productId)}
                    >
                      الدفعات
                    </Button>
                    <Button
                      aria-label={'حذف ' + r.name}
                      className="quiet"
                      icon="close"
                      disabled={busy}
                      onClick={() => {
                        fail('');
                        cart(rows.filter((x) => x !== r));
                      }}
                    />
                  </div>
                </div>
                <small>
                  {r.unitName} · <bdi>{money(r.amountMinor, r.minorUnitScale, r.currencyCode)}</bdi>
                </small>
                {isRx(r.productId) && <RxBadge />}
                <div className="till-qty">
                  <Button
                    className="quiet"
                    aria-label="زيادة"
                    disabled={busy}
                    onClick={() => adjust(r, 1)}
                  >
                    +
                  </Button>
                  <input
                    aria-label={'كمية ' + r.name}
                    aria-invalid={over || undefined}
                    inputMode="numeric"
                    maxLength={19}
                    disabled={busy}
                    value={r.quantity}
                    onChange={(e) => update(r.productUnitId, e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key !== 'Enter') return;
                      // Otherwise the same key press would activate the alert it opens.
                      e.preventDefault();
                      exceeds(rows, r.productId);
                    }}
                    onBlur={(e) => {
                      // Moving to this line's own buttons is already a correction.
                      const next = e.relatedTarget;
                      if (!(next && e.currentTarget.closest('article')?.contains(next)))
                        exceeds(rows, r.productId);
                    }}
                  />
                  <Button
                    aria-label="إنقاص"
                    className="quiet"
                    disabled={busy}
                    onClick={() => adjust(r, -1)}
                  >
                    −
                  </Button>
                </div>
                {known && most !== null && (
                  <small className={'till-stock ' + (over ? 'out' : 'ok')}>
                    {over ? 'الكمية تتجاوز المتاح: ' : 'المتاح للبيع: '}
                    {count(most, r.unitName)}
                  </small>
                )}
                {low.some((item) => item.productId === r.productId) && (
                  <small className="till-low-chip">
                    <Icon name="warning" />
                    عند الحد الأدنى أو دونه
                  </small>
                )}
                {known && <ExpiryChip stock={known} />}
                {known &&
                  issued(known, demand(rows, r.productId) ?? 0n)
                    .slice(0, 3)
                    .map((b, i) => (
                      <BatchLine
                        key={i}
                        batch={b}
                        today={known.today}
                        alertDays={known.expiryAlertDays}
                      />
                    ))}
              </article>
            );
          })
        ) : (
          <div className="till-empty">
            <Icon name="cart" />
            <strong>السلة فارغة</strong>
            <small>اختر صنفًا ثم وحدة البيع</small>
          </div>
        )}
        {expiring && (
          <div className="till-alert" role="status">
            في السلة أصناف قريبة من انتهاء الصلاحية. راجع الدفعة مع العميل؛ سيُطلب منك تأكيدها قبل حفظ
            المسودة.
          </div>
        )}
      </div>
      <div className="till-basket-foot">
        {canCredit &&
          (customer ? (
            <div className="till-account">
              {customer.name} · {customer.lastFour}
              <small>
                المتاح للآجل: <bdi>{format(customer, customer.available)}</bdi>
              </small>
              <Button className="quiet" disabled={busy} onClick={() => assign(null)}>
                إزالة العميل
              </Button>
            </div>
          ) : (
            <Button className="quiet" icon="user" disabled={busy} onClick={() => pick(true)}>
              اختيار عميل للآجل
            </Button>
          ))}
        <div className="till-sum">
          الإجمالي التقديري
          <strong>
            <bdi>{total}</bdi>
          </strong>
        </div>
        <small>
          الحفظ لا يخصم من المخزون. تراجع الأسعار عند استعادة السلة وعلى الخادم قبل الترحيل. لا يُحفظ
          اختيار العميل.
        </small>
        {storageError && (
          <Notice kind="error">
            تعذّر حفظ السلة محليًا. فعّل التخزين المحلي قبل حفظ المسودة لتجنب تكرار عملية غير مؤكدة.
          </Notice>
        )}
        <Button
          icon="clipboard"
          disabled={busy || lookup || storageError || !rows.length || !value}
          onClick={() => void save()}
        >
          {checking ? 'جارٍ مراجعة المخزون…' : busy ? 'جارٍ الحفظ…' : 'حفظ المسودة ومراجعتها'}
        </Button>
      </div>
    </div>
  );
  return (
    <div className={mobile ? 'till-cart-view' : 'till-catalog-view'}>
      <div className="till-mobile-bar">
        <Button
          className="till-mobile"
          icon={mobile ? 'arrow' : 'cart'}
          onClick={() => {
            toggle(!mobile);
            window.scrollTo(0, 0);
          }}
        >
          {mobile ? (
            'العودة للأصناف'
          ) : (
            <>
              السلة ({rows.length}) · <bdi>{total}</bdi>
            </>
          )}
        </Button>
        {canCredit && !mobile && (
          <Button className="till-mobile quiet" icon="user" disabled={busy} onClick={() => pick(true)}>
            {customer ? 'العميل: ' + customer.name : 'اختيار العميل'}
          </Button>
        )}
      </div>
      {customerNote && !customer && (
        <Notice kind="success">{customerNote} لم يُفتح له حساب آجل بعد؛ يمكن البيع نقدًا.</Notice>
      )}
      {error && !serverText && <Notice kind="error">{error}</Notice>}
      <CheckoutLayout catalog={search} basket={basket} />
      {options && (
        <Modal title={options[0]?.name ?? ''} dismissible close={() => list(undefined)}>
          <p>اختر وحدة البيع لإضافتها إلى السلة</p>
          {(() => {
            const known = stock.get(options[0]?.productId ?? ''),
              next = known?.batches[0];
            return (
              known && (
                <div className="till-available">
                  <StockBadge stock={known} />
                  {next && (
                    <BatchLine batch={next} today={known.today} alertDays={known.expiryAlertDays} />
                  )}
                </div>
              )
            );
          })()}
          {options.map((r) => (
            <button key={r.productUnitId} className="till-option" onClick={() => add(r)}>
              <Icon name="plus" />
              {r.unitName}
              <bdi>{money(r.amountMinor, r.minorUnitScale, r.currencyCode)}</bdi>
            </button>
          ))}
        </Modal>
      )}
      {alert && (
        <StockAlert
          items={alert}
          close={() => warnStock(undefined)}
          action={
            short.length
              ? {
                  label: 'ضبط السلة على المتاح',
                  run: () => {
                    fail('');
                    cart(fit(rows, stock));
                    warnStock(undefined);
                  },
                }
              : undefined
          }
        />
      )}
      {serverText && (
        <StockAlert
          text={serverText}
          close={() => setServerText('')}
          action={{
            label: 'تحديث المتاح',
            run: () => {
              setServerText('');
              void refresh(rows.map((r) => r.productId));
            },
          }}
        />
      )}
      {pendingExpiry && (
        <ExpiryAlert
          items={pendingExpiry}
          close={() => askExpiry(undefined)}
          confirm={() => {
            askExpiry(undefined);
            submit();
          }}
        />
      )}
      {accounts && (
        <Accounts
          branch={branch}
          canCreate={
            permissions.includes('customers.account.link') &&
            permissions.includes('orders.create')
          }
          close={() => pick(false)}
          select={(c, created) => {
            assign(c);
            noteCustomer(created ? `أُضيف العميل «${created}».` : '');
            pick(false);
          }}
        />
      )}
      {batchesFor &&
        (() => {
          const row = rows.find((r) => r.productId === batchesFor),
            known = stock.get(batchesFor);
          return (
            <Modal
              title={'دفعات ' + (row?.name ?? 'الصنف')}
              dismissible
              close={() => inspectBatches(undefined)}
            >
              <p>
                المتاح للبيع{' '}
                {known && row ? count(BigInt(known.availableBase), row.unitName) : 'غير معروف'} ·{' '}
                {known ? known.batches.length : 0} دفعة
              </p>
              {!known ? (
                <Notice kind="empty">تعذّرت قراءة الدفعات. حدّث الصفحة ثم أعد المحاولة.</Notice>
              ) : !known.batches.length ? (
                <Notice kind="empty">لا توجد دفعات صالحة لهذا الصنف.</Notice>
              ) : (
                known.batches.map((b, i) => (
                  <BatchLine
                    key={i}
                    batch={b}
                    today={known.today}
                    alertDays={known.expiryAlertDays}
                    {...(row ? { quantity: count(BigInt(b.availableBase), row.unitName) } : {})}
                  />
                ))
              )}
              <small>عند الترحيل تُخصم الدفعات الأقرب انتهاءً أولًا.</small>
            </Modal>
          );
        })()}
    </div>
  );
}
