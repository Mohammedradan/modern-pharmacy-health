import { useEffect, useRef, useState } from 'react';
import { Button, Icon, Notice, SearchField } from '../ui/controls';
import { CheckoutLayout } from '../ui/layouts';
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
  type Context,
  type Customer,
  type Row,
} from './model';
import type { Product } from '../catalog/model';
function Accounts({
  branch,
  select,
  close,
}: {
  branch: string;
  select: (c: Customer) => void;
  close: () => void;
}) {
  const [q, set] = useState(''),
    [results, show] = useState<Customer[]>(),
    [error, fail] = useState('');
  useEffect(() => {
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
  }, [branch, q]);
  return (
    <Modal title="حساب العميل" close={close}>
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
    </Modal>
  );
}
export function Counter({ ctx, open }: { ctx: Context; open: (id: string) => void }) {
  const { branch, permissions } = ctx;
  const [query, set] = useState(''),
    [stack, pages] = useState<string[]>([]),
    [products, show] = useState<Product[]>(),
    [catalogError, warn] = useState(''),
    [options, list] = useState<Row[]>(),
    [lookup, working] = useState(false),
    [rows, cart] = useState<Row[]>([]),
    [customer, assign] = useState<Customer | null>(null),
    [accounts, pick] = useState(false),
    [mobile, toggle] = useState(false),
    [version, reload] = useState(0);
  const input = useRef<HTMLInputElement>(null),
    { send, busy, error, fail } = useCommand(branch);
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
      list(await choose(branch, id ?? scan!.product.id, scan?.productUnit.id));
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
  function adjust(r: Row, n: number) {
    try {
      const q = BigInt(quantity(r.quantity || '0')) + BigInt(n);
      update(r.productUnitId, String(q < 1n ? 1n : q));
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
    else cart([...rows, item]);
    input.current?.select();
  }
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
          {products.slice(0, 12).map((p) => (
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
              <small>{p.requiresPrescription ? 'يتطلب وصفة' : p.genericName}</small>
            </button>
          ))}
        </div>
      )}
      <div className="ui-pages">
        <Button className="quiet" disabled={!stack.length} onClick={() => pages(stack.slice(0, -1))}>
          السابق
        </Button>
        <small>صفحة {stack.length + 1}</small>
        <Button
          className="quiet"
          disabled={!products || products.length < 13}
          onClick={() => products && pages([...stack, products[11]?.sku ?? ''])}
        >
          التالي
        </Button>
      </div>
    </div>
  );
  const basket = (
    <div className="panel till-basket">
      <div className="till-head">
        <h2>
          <Icon name="cart" /> سلة البيع ({rows.length})
        </h2>
        {!!rows.length && (
          <Button
            className="quiet"
            disabled={busy}
            onClick={() => {
              if (confirm('تفريغ السلة؟')) {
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
      {rows.length ? (
        rows.map((r) => (
          <article key={r.productUnitId}>
            <div className="till-head">
              <strong>{r.name}</strong>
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
            <small>
              {r.unitName} · <bdi>{money(r.amountMinor, r.minorUnitScale, r.currencyCode)}</bdi>
            </small>
            <div className="till-qty">
              <Button className="quiet" aria-label="زيادة" disabled={busy} onClick={() => adjust(r, 1)}>
                +
              </Button>
              <input
                aria-label={'كمية ' + r.name}
                inputMode="numeric"
                maxLength={19}
                disabled={busy}
                value={r.quantity}
                onChange={(e) => update(r.productUnitId, e.target.value)}
              />
              <Button aria-label="إنقاص" className="quiet" disabled={busy} onClick={() => adjust(r, -1)}>
                −
              </Button>
            </div>
          </article>
        ))
      ) : (
        <div className="till-empty">
          <Icon name="cart" />
          <strong>السلة فارغة</strong>
          <small>اختر صنفًا ثم وحدة البيع</small>
        </div>
      )}
      <div className="till-sum">
        الإجمالي التقديري
        <strong>
          <bdi>{total}</bdi>
        </strong>
      </div>
      <small>الحفظ لا يخصم من المخزون. راجع سعر الخادم قبل الترحيل.</small>
      <Button
        icon="clipboard"
        disabled={busy || lookup || !rows.length || !value}
        onClick={() =>
          send(
            () => draft(rows, customer),
            'sale',
            (id) => {
              cart([]);
              assign(null);
              toggle(false);
              change('');
              open(id);
            },
          )
        }
      >
        {busy ? 'جارٍ الحفظ…' : 'حفظ المسودة ومراجعتها'}
      </Button>
    </div>
  );
  return (
    <div className={mobile ? 'till-cart-view' : 'till-catalog-view'}>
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
      {error && <Notice kind="error">{error}</Notice>}
      <CheckoutLayout catalog={search} basket={basket} />
      {options && (
        <Modal title={options[0]?.name ?? ''} close={() => list(undefined)}>
          <p>اختر وحدة البيع لإضافتها إلى السلة</p>
          {options.map((r) => (
            <button key={r.productUnitId} className="till-option" onClick={() => add(r)}>
              <Icon name="plus" />
              {r.unitName}
              <bdi>{money(r.amountMinor, r.minorUnitScale, r.currencyCode)}</bdi>
            </button>
          ))}
        </Modal>
      )}
      {accounts && (
        <Accounts
          branch={branch}
          close={() => pick(false)}
          select={(c) => {
            assign(c);
            pick(false);
          }}
        />
      )}
    </div>
  );
}
