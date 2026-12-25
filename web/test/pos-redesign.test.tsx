import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Counter } from '../src/pos/Counter';
import { Document } from '../src/pos/Document';
import { PlatformApiError } from '../src/lib/api-client';

const request = vi.hoisted(() => vi.fn());
vi.mock('../src/dashboard', () => ({ api: { request }, login: vi.fn() }));

/* ------------------------------------------------------------------ fixtures */
const product = {
  id: 'p',
  sku: 'MP-1',
  name: 'باراسيتامول',
  genericName: null,
  categoryId: null,
  baseUnitId: 'u',
  trackingPolicy: 'batch_expiry_required',
  requiresPrescription: false,
  isActive: true,
  isSplittable: true,
};
const rxProduct = { ...product, id: 'rx', sku: 'RX-9', name: 'أموكسيسيلين', requiresPrescription: true };
const stockReply = (expiryDate = '2028-05-01', available = '25') => ({
  branchId: 'b',
  today: '2026-12-23',
  expiryAlertDays: 90,
  lowStockThreshold: 10,
  products: [
    {
      productId: 'p',
      unitName: 'شريط',
      availableBase: available,
      batches: [{ batchNumber: 'LATE', expiryDate, availableBase: available }],
    },
  ],
});
const ctx = {
  viewerId: 'u',
  branch: 'b',
  name: 'الفرع',
  permissions: ['sales.sale.create', 'catalog.product.read'],
};
const orderLine = (id: string) => ({
  id,
  product_id: 'p',
  product_name_snapshot: 'باراسيتامول',
  sku_snapshot: 'MP-1',
  entered_quantity_numerator: '2',
  entered_quantity_denominator: '1',
  unit_price_minor: '1000',
  line_total_minor: '2000',
  unit_name: 'شريط',
});
const orderSale = {
  id: 's',
  branch_id: 'b',
  currency_code: 'YER',
  currency_minor_scale: 2,
  tax_minor: '0',
  delivery_fee_minor: '0',
  total_minor: '4000',
  created_at: '2026-12-23T09:00:00.000Z',
  sale_number: 'S-1',
  status: 'posted',
  source_type: 'order',
  source_order_id: 'o',
  source_order_number: 'ORD-7',
  invoiceId: null,
  customer_id: null,
  creditCustomer: null,
  lines: [orderLine('l1'), orderLine('l2')],
};
const draftSale = {
  ...orderSale,
  id: 's',
  status: 'draft',
  source_type: 'pos',
  source_order_id: null,
  source_order_number: null,
  lines: [{ ...orderLine('l1'), product_id: 'p' }],
  dispense: {
    today: '2026-12-23',
    expiryAlertDays: 90,
    items: [
      {
        productId: 'p',
        productName: 'باراسيتامول',
        unitName: 'شريط',
        requestedBase: '5',
        availableBase: '2',
        batches: [{ batchNumber: 'LATE', expiryDate: '2028-05-01', quantityBase: '2' }],
      },
    ],
  },
};
const readySale = {
  ...draftSale,
  dispense: {
    ...draftSale.dispense,
    items: [{ ...draftSale.dispense.items[0]!, requestedBase: '2', availableBase: '5' }],
  },
};
afterEach(() => {
  cleanup();
  localStorage.clear();
  request.mockReset();
});

/** No path in the till may leave two modal dialogs open at once. */
const openDialogs = () => document.querySelectorAll('dialog[open]').length;

/* ------------------------------------------------- visible item information */
describe('item information at the till', () => {
  it('keeps the nearest expiry on every card, even when it is not near', async () => {
    request.mockImplementation((path: string) => {
      if (path.startsWith('/sales/availability')) return Promise.resolve(stockReply('2028-05-01'));
      if (path.startsWith('/catalog/products?'))
        return Promise.resolve({ branchId: 'b', products: [product] });
      return Promise.reject(new Error('unexpected ' + path));
    });
    render(<Counter ctx={ctx} open={vi.fn()} />);
    await screen.findByText('المتاح 25 شريط');
    const chip = document.querySelector('.till-expiry');
    expect(chip).toBeTruthy();
    // A far expiry is stated plainly; only a near one takes the warning tone.
    expect(chip!.className).toBe('till-expiry');
    expect(chip!.textContent).toMatch(/2028/);
    expect(chip!.querySelector('bdi')?.getAttribute('dir')).toBe('ltr');
  });

  it('marks a prescription item on its card in words and with an icon', async () => {
    request.mockImplementation((path: string) => {
      if (path.startsWith('/sales/availability'))
        return Promise.resolve({ ...stockReply(), products: [] });
      if (path.startsWith('/catalog/products?'))
        return Promise.resolve({ branchId: 'b', products: [rxProduct] });
      return Promise.reject(new Error('unexpected ' + path));
    });
    render(<Counter ctx={ctx} open={vi.fn()} />);
    const card = await screen.findByRole('button', { name: /RX-9/ });
    const badge = card.querySelector('.till-rx');
    expect(badge?.textContent).toContain('يتطلب وصفة');
    expect(badge?.querySelector('use')?.getAttribute('href')).toBe('/icons.svg#prescription');
    expect((card as HTMLButtonElement).disabled).toBe(true);
  });

  it('asks the server once per product for the prescription flag of an order sale', async () => {
    request.mockImplementation((path: string) => {
      if (path === '/sales/s?workspace=1') return Promise.resolve({ sale: orderSale });
      if (path === '/catalog/products/p')
        return Promise.resolve({ product: { requiresPrescription: true } });
      return Promise.reject(new Error('unexpected ' + path));
    });
    render(<Document id="s" ctx={{ ...ctx, permissions: ['sales.sale.read'] }} close={vi.fn()} />);
    // Two lines of the same product, so exactly one probe is allowed.
    expect((await screen.findAllByText('يتطلب وصفة')).length).toBe(2);
    expect(request.mock.calls.filter(([path]) => path === '/catalog/products/p')).toHaveLength(1);
    expect(openDialogs()).toBe(1);
  });

  it('shows the sale unchanged when the prescription probe fails', async () => {
    request.mockImplementation((path: string) => {
      if (path === '/sales/s?workspace=1') return Promise.resolve({ sale: orderSale });
      if (path === '/catalog/products/p') return Promise.reject(new Error('offline'));
      return Promise.reject(new Error('unexpected ' + path));
    });
    render(<Document id="s" ctx={{ ...ctx, permissions: ['sales.sale.read'] }} close={vi.fn()} />);
    await screen.findByText('S-1');
    await waitFor(() =>
      expect(request.mock.calls.some(([path]) => path === '/catalog/products/p')).toBe(true),
    );
    expect(screen.queryByText('يتطلب وصفة')).toBeNull();
    expect(screen.getByText(/للعرض فقط/)).toBeTruthy();
  });
});

/* ------------------------------------------------------ one dialog at a time */
describe('a single open dialog', () => {
  it('replaces the document with the shortage window instead of stacking on it', async () => {
    request.mockImplementation((path: string) => {
      if (path === '/sales/s?workspace=1') return Promise.resolve({ sale: draftSale });
      return Promise.reject(new Error('unexpected ' + path));
    });
    const user = userEvent.setup();
    render(
      <Document
        id="s"
        ctx={{ ...ctx, permissions: ['sales.sale.read', 'sales.sale.post', 'sales.sale.create'] }}
        close={vi.fn()}
      />,
    );
    await user.click(await screen.findByRole('button', { name: 'ترحيل البيع وخصم المخزون' }));
    const shortage = await screen.findByRole('dialog', { name: 'المخزون غير كافٍ' });
    expect(shortage).toBeTruthy();
    expect(openDialogs()).toBe(1);
    // Dismissing the window brings the review back, still as the only dialog.
    await user.click(screen.getByRole('button', { name: 'تعديل يدوي' }));
    await screen.findByRole('dialog', { name: 'تفاصيل البيع' });
    expect(openDialogs()).toBe(1);
  });

  it('keeps one dialog open when the server refuses the post', async () => {
    request.mockImplementation((path: string) => {
      if (path === '/sales/s?workspace=1') return Promise.resolve({ sale: readySale });
      if (path === '/sales/s/post')
        return Promise.reject(
          new PlatformApiError('المخزون غير كافٍ من «باراسيتامول»: المتاح 1 شريط والمطلوب 2 شريط.', {
            status: 409,
            code: 'INSUFFICIENT_STOCK',
          }),
        );
      return Promise.reject(new Error('unexpected ' + path));
    });
    const user = userEvent.setup();
    render(
      <Document
        id="s"
        ctx={{ ...ctx, permissions: ['sales.sale.read', 'sales.sale.post', 'sales.sale.create'] }}
        close={vi.fn()}
      />,
    );
    await user.click(await screen.findByRole('button', { name: 'ترحيل البيع وخصم المخزون' }));
    await user.click(screen.getByRole('button', { name: 'تأكيد الترحيل' }));
    await screen.findByRole('dialog', { name: 'المخزون غير كافٍ' });
    expect(openDialogs()).toBe(1);
  });
});

/* --------------------------------------------------------- visual contracts */
const webRoot = existsSync(join(process.cwd(), 'src', 'style.css'))
  ? process.cwd()
  : resolve(process.cwd(), 'web');
const read = (path: string) => readFileSync(join(webRoot, path), 'utf8');
const pos = read('src/pos/pos.css');
const declarations = (source: string) => {
  const values: Record<string, string> = {};
  for (const [, name, value] of source.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi))
    if (name && value) values[name] = value.trim();
  return values;
};
const light = declarations(read('../server/public/design-tokens.css'));
const style = read('src/style.css');
const dark = declarations(
  style.match(/:root:is\(\[data-theme="dark"\],\s*\.theme-dark\)\s*\{([^}]*)\}/s)?.[1] ?? '',
);
function luminance(hex: string): number {
  const value = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-f]{6}$/i.test(value)) throw new Error('Invalid six-digit color: ' + hex);
  const channels = [0, 2, 4].map((start) => {
    const channel = Number.parseInt(value.slice(start, start + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return channels[0]! * 0.2126 + channels[1]! * 0.7152 + channels[2]! * 0.0722;
}
const contrast = (foreground: string, background: string) => {
  const [lighter, darker] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (lighter! + 0.05) / (darker! + 0.05);
};
const block = (pattern: RegExp) => {
  const found = pattern.exec(pos);
  if (!found?.[1]) throw new Error('Missing rule: ' + pattern.source);
  return found[1];
};

describe('prescription and expiry styling', () => {
  it('paints the prescription badge with the locked purple pair in both themes', () => {
    const rx = block(/\.till \.till-rx,\s*\.till-modal \.till-rx\s*\{([^}]*)\}/);
    expect(rx).toMatch(/color:\s*var\(--purple\)/);
    expect(rx).toMatch(/background:\s*var\(--purple-soft\)/);
    expect(rx).toMatch(/border:\s*1px solid var\(--purple-line\)/);
    for (const theme of [light, dark]) {
      expect(contrast(theme['--purple']!, theme['--purple-soft']!)).toBeGreaterThanOrEqual(4.5);
    }
    // The card icon keeps its own tone against the badge, not the card's.
    expect(block(/\.till \.till-products \.till-rx svg:first-child\s*\{([^}]*)\}/)).toMatch(
      /background:\s*transparent/,
    );
  });

  it('separates a natural expiry from a near one without new colour values', () => {
    const chip = block(/\.till \.till-expiry,\s*\.till-modal \.till-expiry\s*\{([^}]*)\}/);
    expect(chip).toMatch(/color:\s*var\(--muted\)/);
    expect(chip).toMatch(/background:\s*var\(--surface-muted\)/);
    expect(block(/\.till \.till-expiry\.near,\s*\.till-modal \.till-expiry\.near\s*\{([^}]*)\}/)).toMatch(
      /background:\s*var\(--warning-soft\)/,
    );
    for (const theme of [light, dark]) {
      expect(contrast(theme['--muted']!, theme['--surface-muted']!)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(theme['--warning']!, theme['--warning-soft']!)).toBeGreaterThanOrEqual(4.5);
    }
    // No hand-written colour entered the till with these badges.
    expect(pos).not.toMatch(/#[0-9a-f]{3,8}\b/i);
  });

  it('holds the basket footer in view while only the lines scroll', () => {
    const shell = block(/\.till \.checkout-layout > section:last-child\s*\{([^}]*)\}/);
    expect(shell).toMatch(/inset-block-start:\s*90px/);
    expect(shell).toMatch(/block-size:\s*calc\(100dvh - 110px\)/);
    expect(block(/\.till-basket\s*\{([^}]*)\}/)).toMatch(
      /grid-template-rows:\s*auto minmax\(0, 1fr\) auto/,
    );
    const lines = block(/\.till-basket-lines\s*\{([^}]*)\}/);
    expect(lines).toMatch(/overflow-block:\s*auto/);
    expect(lines).toMatch(/min-block-size:\s*0/);
    expect(block(/\.till-basket-foot\s*\{\s*display:\s*grid;([^}]*)\}/)).toMatch(
      /border-block-start:\s*1px solid var\(--line\)/,
    );
  });

  it('floats the phone bar clear of the dock and the safe area', () => {
    expect(pos).toMatch(
      /\.till-mobile-bar\s*\{\s*display:\s*grid;[^}]*inset-block-end:\s*calc\(64px \+ env\(safe-area-inset-bottom, 0px\)\);\s*z-index:\s*calc\(var\(--z-mobile-dock\) - 1\)/,
    );
    expect(pos).toMatch(/\.till-catalog-view,\s*\.till-cart-view\s*\{[^}]*padding-block-end:/);
    // The till stylesheet stays free of directional physical properties.
    expect(pos).not.toMatch(
      /(?:^|[\s;{])(?:margin|padding|border)-(?:left|right)\s*:|(?:^|[\s;{])(?:left|right|top|bottom)\s*:\s*[^;]/,
    );
  });
});
