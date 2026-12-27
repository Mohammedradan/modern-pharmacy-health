/**
 * UI hotfix verification (branch selector, attention cards, orders table,
 * invoice print). Layout truths that jsdom cannot compute are asserted from
 * the shipped CSS/TSX source — the same convention as dashboard-layout.test.ts —
 * plus a jsdom render of the printed invoice document.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

/** The print-portal test resolves Document.tsx with a stubbed API client. */
const request = vi.hoisted(() => vi.fn());
vi.mock('../src/dashboard', () => ({ api: { request }, login: vi.fn() }));

const cwd = process.cwd();
const webRoot = existsSync(join(cwd, 'src', 'style.css')) ? cwd : resolve(cwd, 'web');
const read = (path: string) => readFileSync(join(webRoot, path), 'utf8');

const styleCss = read('src/style.css');
const accountCss = read('src/account.css');
const componentsCss = read('src/ui/components.css');
const dispatchCss = read('src/dispatch/dispatch.css');
const dashboardCss = read('src/dashboard/dashboard-overview.css');
const posCss = read('src/pos/pos.css');
const documentTsx = read('src/pos/Document.tsx');

/** The @media print block of pos.css that owns the invoice sheet. */
const printCss = posCss.slice(posCss.indexOf('@media print'));

/** Body of the first rule whose selector matches `selector` (whitespace-flexible). */
const rule = (source: string, selector: string) => {
  const pattern = new RegExp(
    selector
      .trim()
      .split(/\s+/)
      .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('\\s+') + '\\s*\\{([^}]*)\\}',
  );
  const found = pattern.exec(source);
  if (!found?.[1]) throw new Error('Missing rule: ' + selector);
  return found[1];
};

afterEach(() => {
  cleanup();
});

/* ------------------------------------------------- 1. branch selector budget */
describe('branch selector in the top bar', () => {
  it('uses a fixed flexible band instead of container percentages on desktop', () => {
    const headerBranch = rule(accountCss, 'header .branch');
    expect(headerBranch).toMatch(/flex:\s*none/);
    expect(headerBranch).toMatch(/min-width:\s*140px/);
    expect(headerBranch).toMatch(/max-width:\s*240px/);
    expect(headerBranch).toMatch(/white-space:\s*nowrap/);
    // No percentage budget may resolve against the narrow .account-area again:
    // that is what clipped «الفرع الرئيسي» to «ال…» beside free header space.
    const shared = /\.branch,\s*\n\.account\s*\{([^}]*)\}/.exec(styleCss)?.[1] ?? '';
    expect(shared).not.toMatch(/max-width/);
    expect(styleCss).not.toContain('max-width: 24%');
    expect(accountCss).not.toContain('max-width: 24%');
  });

  it('caps the branch at 180px on the tablet band and keeps a 40px phone control', () => {
    expect(styleCss).toMatch(/@media \(max-width:\s*991px\)[\s\S]*?\.branch\s*\{[^}]*max-width:\s*180px/);
    expect(accountCss).toMatch(/@media \(max-width:\s*740px\)[\s\S]*?header \.branch\s*\{[^}]*min-width:\s*40px/);
    // The label still ellipsizes inside the span (title tooltip carries the full name).
    expect(accountCss).toMatch(/\.branch span\s*\{[^}]*text-overflow:\s*ellipsis/);
  });

  it('keeps the toolbar balanced: search flexes into the leftover space', () => {
    expect(styleCss).toMatch(/\.search\s*\{[^}]*flex:\s*1/);
    expect(rule(accountCss, '.account-area')).toMatch(/min-width:\s*0/);
  });
});

/* ------------------------------------------------ 2. attention cards on home */
describe('«ما يحتاج انتباهك الآن» cards', () => {
  it('respects a 240px card floor so words never break letter-by-letter', () => {
    expect(dashboardCss).toMatch(
      /\.dashboard-attention-grid\s*\{[^}]*grid-template-columns:\s*repeat\(auto-fit,\s*minmax\(min\(100%,\s*240px\),\s*1fr\)\)/,
    );
    // Document the medium-screen math: four tracks need 4×240px + 3 gaps (996px);
    // the strip at 1440px (≈1078px content − 2×20px padding ≈ 1038px) still shows
    // one row of four, while the ≈745px strip at 1024px reflows to three columns
    // instead of crushing Arabic words into vertical letter stacks.
    expect(4 * 240 + 3 * 12).toBeLessThanOrEqual(1038);
    expect(4 * 240 + 3 * 12).toBeGreaterThan(745);
    expect(3 * 240 + 2 * 12).toBeLessThanOrEqual(745);
  });

  it('wraps card copy at word boundaries only, without squeezing between icon and counter', () => {
    for (const selector of ['.dashboard-attention-copy strong', '.dashboard-attention-copy small']) {
      const block = rule(dashboardCss, selector);
      expect(block, selector).toMatch(/overflow-wrap:\s*break-word/);
      expect(block, selector).toMatch(/word-break:\s*normal/);
      expect(block, selector).not.toMatch(/anywhere/);
    }
    expect(rule(dashboardCss, '.dashboard-attention-copy')).toMatch(/min-width:\s*0/);
    expect(rule(dashboardCss, '.dashboard-tasks.dashboard-attention .dashboard-attention-item')).toMatch(
      /grid-template-columns:\s*auto minmax\(0,\s*1fr\) auto/,
    );
    expect(rule(dashboardCss, '.dashboard-attention-count')).toMatch(/white-space:\s*nowrap/);
  });

  it('keeps the «مبيعات اليوم» amount whole and separates it from its description line', () => {
    const bdi = rule(styleCss, '.dashboard-sales-value > bdi');
    expect(bdi).toMatch(/white-space:\s*nowrap/);
    expect(bdi).not.toMatch(/anywhere/);
    expect(rule(styleCss, '.dashboard-sales-value')).toMatch(/flex-wrap:\s*wrap/);
    expect(rule(styleCss, '.dashboard-sales-value > small')).toMatch(/word-break:\s*normal/);
  });
});

/* ------------------------------------------------- 3. orders queue table */
describe('«الطلبات والعمليات» queue table on medium screens', () => {
  it('keeps a 1040px table floor inside the horizontal scroll viewport at 1024px', () => {
    const table = rule(dispatchCss, '.dispatch-page.orders .ui-table');
    expect(table).toMatch(/table-layout:\s*fixed/);
    expect(table).toMatch(/min-width:\s*1040px/);
    // 1024px viewport − 218px rail − 2×3% padding leaves ≈700px: less than the
    // floor, so the viewport scrolls instead of squeezing the columns.
    expect(rule(componentsCss, '.ui-table-viewport')).toMatch(/overflow-x:\s*auto/);
  });

  it('never splits the «التفاصيل» button, the order badge or the time cell', () => {
    expect(rule(dispatchCss, '.dispatch-row-actions .ui-button')).toMatch(/white-space:\s*nowrap/);
    expect(rule(dispatchCss, '.dispatch-number')).toMatch(/white-space:\s*nowrap/);
    expect(rule(dispatchCss, '.dispatch-order-time')).toMatch(/white-space:\s*nowrap/);
    expect(rule(dispatchCss, '.dispatch-ltr-id')).toMatch(/white-space:\s*nowrap/);
  });

  it('wraps table text at word boundaries only, with clear inline-end padding', () => {
    const td = rule(dispatchCss, '.dispatch-page.orders .ui-table td');
    expect(td).toMatch(/overflow-wrap:\s*break-word/);
    expect(td).toMatch(/word-break:\s*normal/);
    expect(td).not.toMatch(/anywhere/);
    expect(dispatchCss).toMatch(
      /\.dispatch-page\.orders \.ui-table td:nth-child\(6\)\s*\{[^}]*padding-inline-end:\s*var\(--s-md\)/,
    );
  });

  it('releases the table floor in the card band so phones never scroll the dense table', () => {
    expect(dispatchCss).toMatch(
      /@media \(max-width:\s*991px\)[\s\S]*?\.dispatch-page\.orders \.ui-table\s*\{[^}]*table-layout:\s*auto;[^}]*min-width:\s*0/,
    );
  });

  it('applies the same no-split guard to every DataTable button and badge', () => {
    expect(rule(componentsCss, '.ui-table .ui-button, .ui-table .status')).toMatch(/white-space:\s*nowrap/);
    const td = rule(componentsCss, '.ui-table td');
    expect(td).toMatch(/overflow-wrap:\s*break-word/);
    expect(td).toMatch(/word-break:\s*normal/);
  });
});

/* ------------------------------------------------- 4. invoice print document */
describe('printed invoice template (@media print in pos/Document.tsx)', () => {
  it('declares balanced A4 page margins and hides all surrounding app chrome', () => {
    expect(printCss).toMatch(/@page\s*\{[^}]*size:\s*A4;[^}]*margin:\s*14mm 12mm/);
    expect(printCss).toMatch(/body:has\(\.till\) > :not\(\.till-print\)[^}]*display:\s*none !important/s);
    expect(printCss).toMatch(/\.till-print\s*\{[^}]*display:\s*block/);
    expect(printCss).toMatch(/\.till-print\s*\{[^}]*direction:\s*rtl/);
  });

  it('prints a header, a bordered items table and a financial summary box', () => {
    // Document markup
    expect(documentTsx).toContain('className="till-print-head"');
    expect(documentTsx).toContain('className="till-print-brand"');
    expect(documentTsx).toContain('className="till-print-meta"');
    expect(documentTsx).toContain('className="till-print-lines"');
    expect(documentTsx).toContain('الصنف والرمز');
    expect(documentTsx).toContain('الكمية والوحدة');
    expect(documentTsx).toContain('سعر الوحدة');
    expect(documentTsx).toContain('className="till-print-totals"');
    expect(documentTsx).toContain('رقم عملية البيع المرجعي');
    expect(documentTsx).toContain('className="till-print-foot"');
    expect(documentTsx).toContain('createPortal(<PrintInvoice sale={sale} invoice={invoice} branch={ctx.name} />, document.body)');
    // Print CSS structure
    expect(printCss).toMatch(/\.till-print-head\s*\{[^}]*border-block-end:\s*1\.5pt solid black/);
    expect(printCss).toMatch(/\.till-print-lines th,\s*\n\s*\.till-print-lines td\s*\{[^}]*border:\s*0\.75pt solid black/);
    expect(printCss).toMatch(/\.till-print-totals\s*\{[^}]*border:\s*1pt solid black/);
    expect(printCss).toMatch(/\.till-print-totals\s*\{[^}]*break-inside:\s*avoid/);
    expect(printCss).toMatch(/\.till-print-foot\s*\{[^}]*border-block-start:\s*0\.75pt solid black/);
    expect(printCss).toMatch(/\.till-print-lines thead\s*\{[^}]*display:\s*table-header-group/);
    expect(printCss).toMatch(/\.till-print-lines tr\s*\{[^}]*break-inside:\s*avoid/);
  });

  it('renders the full invoice sheet into the print portal (jsdom)', async () => {
    const { Document } = await import('../src/pos/Document');
    const line = (id: string) => ({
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
    const sale = {
      id: 's',
      branch_id: 'b',
      currency_code: 'YER',
      currency_minor_scale: 2,
      tax_minor: '300',
      delivery_fee_minor: '0',
      total_minor: '4300',
      created_at: '2026-12-23T09:00:00.000Z',
      sale_number: 'S-9',
      status: 'posted',
      source_type: 'pos',
      source_order_id: null,
      source_order_number: null,
      invoiceId: 'inv1',
      customer_id: null,
      creditCustomer: null,
      lines: [line('l1')],
    };
    const invoice = {
      id: 'inv1',
      branch_id: 'b',
      currency_code: 'YER',
      currency_minor_scale: 2,
      tax_minor: '300',
      delivery_fee_minor: '0',
      total_minor: '4300',
      created_at: '2026-12-23T09:00:00.000Z',
      invoice_number: 'INV-000013',
      sale_id: 's',
      status: 'issued',
      issued_at: '2026-12-23T09:05:00.000Z',
      paid_minor: '4300',
      credit_minor: '0',
      lines: [{ ...line('l1'), sale_line_id: 'l1' }],
    };
    request.mockImplementation((path: string) => {
      if (path === '/sales/s?workspace=1') return Promise.resolve({ sale });
      if (path === '/invoices/inv1') return Promise.resolve({ invoice });
      return Promise.reject(new Error('unexpected ' + path));
    });
    render(
      <Document
        id="s"
        ctx={{ viewerId: 'u', branch: 'b', name: 'الفرع الرئيسي', permissions: ['sales.sale.read'] }}
        close={vi.fn()}
      />,
    );
    await screen.findAllByText('INV-000013');
    const sheet = document.body.querySelector('.till-print');
    expect(sheet).toBeTruthy();
    const text = sheet!.textContent ?? '';
    // Header: pharmacy identity, branch, invoice number, date/status line.
    expect(sheet!.querySelector('.till-print-head')).toBeTruthy();
    expect(sheet!.querySelector('.till-print-brand')).toBeTruthy();
    expect(text).toContain('الصيدلية الحديثة');
    expect(text).toContain('الفرع الرئيسي');
    expect(sheet!.querySelector('.till-print-meta')?.textContent).toContain('INV-000013');
    // Organized line-item table with the four required columns.
    const table = sheet!.querySelector('.till-print-lines');
    expect(table?.querySelectorAll('thead th')).toHaveLength(4);
    expect(table?.querySelectorAll('tbody tr')).toHaveLength(1);
    expect(table!.textContent).toContain('MP-1');
    expect(table!.textContent).toContain('شريط');
    // Financial summary box: total, paid, credit and the reference sale number.
    const totals = sheet!.querySelector('.till-print-totals');
    expect(totals?.textContent).toContain('الإجمالي');
    expect(totals?.textContent).toContain('المدفوع');
    expect(totals?.textContent).toContain('الآجل');
    expect(totals?.textContent).toContain('43.00');
    expect(totals?.textContent).toContain('S-9');
    expect(sheet!.querySelector('.till-print-foot')).toBeTruthy();
  });
});

/* ------------------------------------------ no emojis, logical properties only */
describe('hotfix hygiene', () => {
  const cssFiles: Array<[string, string]> = [
    ['account.css', accountCss],
    ['components.css', componentsCss],
    ['dispatch.css', dispatchCss],
    ['dashboard-overview.css', dashboardCss],
    ['pos.css', posCss],
  ];

  it('adds no emoji to the touched UI sources', () => {
    const emoji = /\p{Extended_Pictographic}/u;
    for (const [name, source] of [...cssFiles, ['style.css', styleCss] as [string, string], ['Document.tsx', documentTsx] as [string, string]])
      expect(emoji.test(source), name).toBe(false);
  });

  it('keeps the touched stylesheets free of physical left/right box properties', () => {
    const physical = /^\s*(?:left|right|inset-left|inset-right|margin-left|margin-right|padding-left|padding-right|border-left(?:-[\w-]+)?|border-right(?:-[\w-]+)?|text-align\s*:\s*(?:left|right))\s*:/i;
    for (const [name, source] of cssFiles) {
      const offenders = source.split('\n').filter((line) => physical.test(line));
      expect(offenders, name).toEqual([]);
    }
  });
});
