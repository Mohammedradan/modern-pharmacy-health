import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import {
  CourierWaybill,
  GoodsReceipt,
  JournalVoucher,
  OrderSummary,
  PurchaseInvoice,
  PurchaseReturn,
  SalesInvoice,
  SupplierPayment,
  TreatmentQuote,
  printDocument,
  printFilename,
} from '../src/print';

const cwd = process.cwd();
const webRoot = existsSync(join(cwd, 'src', 'style.css')) ? cwd : resolve(cwd, 'web');
const srcDir = join(webRoot, 'src');

const cssFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return cssFiles(full);
    return entry.name.endsWith('.css') ? [full] : [];
  });

const identity = { branchName: 'الفرع الرئيسي' };

afterEach(() => {
  cleanup();
  document.title = '';
  vi.restoreAllMocks();
});

function sheet() {
  const root = document.body.querySelector('.print-root');
  expect(root).toBeTruthy();
  return root as HTMLElement;
}

describe('print engine documents', () => {
  it('renders an A4 sales invoice and a thermal 80mm receipt', () => {
    const lines = [
      {
        id: 'l1',
        name: 'باراسيتامول',
        sku: 'MP-1',
        quantity: '2',
        unit: 'شريط',
        unitPrice: '1000',
        lineTotal: '2000',
      },
    ];
    const { unmount } = render(
      <SalesInvoice
        identity={identity}
        size="a4-portrait"
        number="INV-000013"
        status="مرحّل"
        date="23 ديسمبر 2026"
        customer="عميل الآجل · 4242"
        lines={lines}
        scale={2}
        currency="YER"
        tax="300"
        total="4300"
        paid="4300"
        credit="0"
        saleNumber="S-9"
      />,
    );
    const a4 = sheet();
    expect(a4.getAttribute('data-print-size')).toBe('a4-portrait');
    expect(a4.textContent).toContain('الصيدلية الحديثة');
    expect(a4.textContent).toContain('الفرع الرئيسي');
    expect(a4.textContent).toContain('INV-000013');
    expect(a4.textContent).toContain('باراسيتامول');
    expect(a4.textContent).toContain('MP-1');
    expect(a4.textContent).toContain('شريط');
    expect(a4.textContent).toContain('الإجمالي');
    expect(a4.textContent).toContain('المدفوع');
    expect(a4.textContent).toContain('الآجل');
    expect(a4.textContent).toContain('S-9');
    expect(a4.textContent).toContain('43.00');
    expect(a4.querySelector('.print-table thead th')).toBeTruthy();
    expect(a4.querySelectorAll('.print-table thead th')).toHaveLength(4);
    unmount();
    render(
      <SalesInvoice
        identity={identity}
        size="thermal-80mm"
        number="INV-000013"
        status="مرحّل"
        date="23 ديسمبر 2026"
        lines={lines}
        scale={2}
        currency="YER"
        total="4300"
        paid="4300"
        credit="0"
        saleNumber="S-9"
      />,
    );
    expect(sheet().getAttribute('data-print-size')).toBe('thermal-80mm');
  });

  it('renders a draft and a posted goods receipt on landscape paper', () => {
    const lines = [
      {
        id: '1',
        name: 'أموكسيسيلين',
        sku: 'AMX',
        batch: 'B1',
        expiry: '2027-01-01',
        accepted: '10',
        rejected: '1',
        cost: '500',
        total: '5000',
      },
    ];
    render(
      <GoodsReceipt
        identity={identity}
        number="GR-0001"
        status="مسودة"
        date="2026-12-01"
        source="مورد"
        reference="PO-9"
        draft
        lines={lines}
        scale={2}
        currency="YER"
        total="5000"
      />,
    );
    const root = sheet();
    expect(root.getAttribute('data-print-size')).toBe('a4-landscape');
    expect(root.getAttribute('data-print-draft')).toBe('true');
    expect(root.textContent).toContain('مسودة غير مرحّلة');
    expect(root.textContent).toContain('GR-0001');
    expect(root.textContent).toContain('أمين المخزون');
    cleanup();
    render(
      <GoodsReceipt
        identity={identity}
        number="GR-0001"
        status="مرحّل"
        date="2026-12-01"
        source="مورد"
        lines={lines}
        scale={2}
        currency="YER"
        total="5000"
      />,
    );
    expect(sheet().textContent).not.toContain('مسودة غير مرحّلة');
  });

  it('renders purchase invoice, supplier payment and purchase return', () => {
    render(
      <PurchaseInvoice
        identity={identity}
        number="PINV-1"
        status="مرحّلة"
        date="2026-12-02"
        supplier="مورد صنعاء"
        lines={[
          {
            id: '1',
            name: 'فيتامين',
            sku: 'V1',
            accepted: '5',
            rejected: '0',
            cost: '200',
          },
        ]}
        scale={2}
        currency="YER"
        total="1000"
        paid="400"
        returned="0"
        outstanding="600"
      />,
    );
    expect(sheet().textContent).toContain('فاتورة مشتريات');
    expect(sheet().textContent).toContain('مورد صنعاء');
    cleanup();
    render(
      <SupplierPayment
        identity={identity}
        status="مرحّل"
        date="2026-12-03"
        supplier="مورد صنعاء"
        method="تحويل بنكي"
        reference="TRX-1"
        amount="400"
        scale={2}
        currency="YER"
      />,
    );
    expect(sheet().textContent).toContain('سند صرف مورد');
    expect(sheet().textContent).toContain('المستلم');
    expect(sheet().textContent).toContain('المحاسب');
    cleanup();
    render(
      <PurchaseReturn
        identity={identity}
        number="RET-1"
        status="مرحّل"
        date="2026-12-04"
        supplier="مورد صنعاء"
        invoiceNumber="PINV-1"
        reason="تالف"
        total="100"
        scale={2}
        currency="YER"
      />,
    );
    expect(sheet().textContent).toContain('سند مرتجع مشتريات');
    expect(sheet().textContent).toContain('RET-1');
  });

  it('renders a balanced journal voucher with status badge', () => {
    render(
      <JournalVoucher
        identity={identity}
        number="J-12"
        status="مرحّل"
        date="2026-12-05"
        description="بيع نقدي من نقطة البيع"
        lines={[
          { accountCode: '1101', accountName: 'الصندوق', debit: '10.00', credit: '—' },
          { accountCode: '4101', accountName: 'المبيعات', debit: '—', credit: '10.00' },
        ]}
        debitTotal="10.00"
        creditTotal="10.00"
      />,
    );
    const text = sheet().textContent ?? '';
    expect(text).toContain('قيد يومية');
    expect(text).toContain('J-12');
    expect(text).toContain('مدين');
    expect(text).toContain('دائن');
    expect(text).toContain('المُعدّ');
    expect(text).toContain('المراجع');
    expect(text).toContain('المعتمد');
  });

  it('renders an order summary and a courier waybill with collect amount', () => {
    const props = {
      identity,
      number: 'ORD-8',
      status: 'خرج للتوصيل',
      date: '2026-12-06',
      method: 'توصيل',
      customer: 'أحمد علي',
      phone: '777000111',
      address: 'حدة، صنعاء',
      deliveryNotes: 'الاتصال قبل الوصول',
      courier: 'مندوب الفرع',
      lines: [
        {
          id: '1',
          name: 'شراب',
          sku: 'SYR',
          unit: 'زجاجة',
          quantity: '1',
          unitPrice: '1500',
          currency: 'YER',
        },
      ],
      scale: 2,
      collect: '1500',
      collectCurrency: 'YER',
    };
    render(<OrderSummary {...props} />);
    expect(sheet().textContent).toContain('أمر طلب');
    expect(sheet().textContent).toContain('أحمد علي');
    expect(sheet().textContent).toContain('المبلغ المطلوب تحصيله');
    cleanup();
    render(<CourierWaybill {...props} />);
    const waybill = sheet().textContent ?? '';
    expect(waybill).toContain('بوليصة تسليم');
    expect(waybill).toContain('حدة، صنعاء');
    expect(waybill).toContain('توقيع المستلم');
    expect(waybill).toContain('توقيع المندوب');
    expect(waybill).not.toContain('ملاحظة داخلية للموظفين');
  });

  it('prints a treatment quote without leaking internal pharmacist notes', () => {
    render(
      <TreatmentQuote
        identity={identity}
        title="طلب دواء بالاسم"
        status="التسعيرة جاهزة"
        date="2026-12-07"
        customer="سارة"
        medicine="أيبوبروفين"
        symptoms="صداع"
        patientNote="يفضّل شراب"
        usage="ملعقة كل 8 ساعات"
        lines={[
          {
            name: 'أيبوبروفين شراب',
            quantity: '1/1',
            lineTotal: '2000',
            scale: 2,
          },
        ]}
        total="2000"
        currency="YER"
      />,
    );
    const text = sheet().textContent ?? '';
    expect(text).toContain('ملخص تسعيرة علاج');
    expect(text).toContain('سارة');
    expect(text).toContain('أيبوبروفين');
    expect(text).toContain('ملاحظات العميل');
    expect(text).toContain('تعليمات الاستخدام');
    expect(text).not.toContain('رد الصيدلي');
    expect(text).not.toContain('ملاحظة داخلية');
    expect(text).not.toContain('pharmacist');
  });
});

describe('print job title and active sheet', () => {
  it('sets a descriptive title, marks one sheet, then restores both after print', () => {
    const print = vi.spyOn(window, 'print').mockImplementation(() => {});
    render(
      <>
        <SalesInvoice
          identity={identity}
          size="a4-portrait"
          number="INV-000013"
          status="مرحّل"
          date="اليوم"
          lines={[]}
          scale={2}
          currency="YER"
          total="0"
          paid="0"
          credit="0"
          saleNumber="S-1"
        />
        <JournalVoucher
          identity={identity}
          number="J-1"
          status="مسودة"
          date="اليوم"
          draft
          lines={[]}
          debitTotal="0"
          creditTotal="0"
        />
      </>,
    );
    const roots = [...document.body.querySelectorAll('.print-root')] as HTMLElement[];
    expect(roots).toHaveLength(2);
    const previous = document.title;
    const filename = printFilename('فاتورة', 'INV-000013', 'الفرع الرئيسي');
    expect(filename).toBe('فاتورة_INV-000013_الفرع-الرئيسي');
    printDocument(roots[0], filename);
    expect(print).toHaveBeenCalledTimes(1);
    expect(document.title).toBe(filename);
    expect(roots[0]!.hasAttribute('data-print-active')).toBe(true);
    expect(roots[1]!.hasAttribute('data-print-active')).toBe(false);
    window.dispatchEvent(new Event('afterprint'));
    expect(roots[0]!.hasAttribute('data-print-active')).toBe(false);
    expect(document.title).toBe(previous);
  });
});

describe('print CSS contract', () => {
  it('forbids generic @page rules and keeps only named pages', () => {
    const generic = /@page\s*\{/;
    const stripComments = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, '');
    const named = [
      '@page print-a4-portrait',
      '@page print-a4-landscape',
      '@page print-thermal-80mm',
      '@page guide-print',
      '@page reports-print',
    ];
    const printCss = readFileSync(join(srcDir, 'print', 'print.css'), 'utf8');
    for (const page of named) expect(printCss).toContain(page);
    expect(printCss).toContain('body:has(> .print-root) > *:not(.print-root)');
    expect(printCss).toContain('.print-root:not([data-print-active])');
    expect(printCss).toMatch(
      /\.print-root\[data-print-active\]\[hidden\][^{]*\{[^}]*display:\s*block\s*!important/,
    );
    expect(printCss).toMatch(/background:\s*white/);
    expect(printCss).toMatch(/color:\s*black/);
    expect(printCss).toContain('print-color-adjust: exact');
    for (const file of cssFiles(srcDir)) {
      const source = stripComments(readFileSync(file, 'utf8'));
      expect(source, file).not.toMatch(generic);
    }
  });

  it('uses logical CSS, no emojis, and no leftover till-print paper', () => {
    const emoji = /\p{Extended_Pictographic}/u;
    const physical =
      /(?:^|[;{])\s*(?:left|right|inset-left|inset-right|margin-left|margin-right|padding-left|padding-right|border-left(?:-[\w-]+)?|border-right(?:-[\w-]+)?|text-align\s*:\s*(?:left|right))/i;
    const printDir = join(srcDir, 'print');
    const files = cssFiles(printDir).concat(
      readdirSync(printDir, { recursive: true, encoding: 'utf8' })
        .filter((name) => name.endsWith('.ts') || name.endsWith('.tsx') || name.endsWith('.css'))
        .map((name) => join(printDir, name)),
    );
    for (const file of new Set(files)) {
      const source = readFileSync(file, 'utf8');
      expect(source, file).not.toMatch(emoji);
      if (file.endsWith('.css')) expect(source, file).not.toMatch(physical);
    }
    expect(readFileSync(join(srcDir, 'pos', 'pos.css'), 'utf8')).not.toMatch(/@page\s*\{/);
    expect(readFileSync(join(srcDir, 'pos', 'Document.tsx'), 'utf8')).not.toContain('till-print');
  });
});
