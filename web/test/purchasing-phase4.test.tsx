import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Editor } from '../src/purchasing/Editor';
import { FinanceForm, LineForm } from '../src/purchasing/Forms';
import type { Receipt, Receiving } from '../src/purchasing/model';
import type { Bill } from '../src/purchasing/model';

const request = vi.hoisted(() => vi.fn());
vi.mock('../src/dashboard', () => ({ api: { request } }));
afterEach(() => {
  cleanup();
  request.mockReset();
});
const bill: Bill = {
  id: 'bill', supplier_id: 'supplier', supplier_name: 'مورد', invoice_date: '2026-01-01',
  due_date: null, invoice_number: 'A1', currency_code: 'YER', currency_minor_scale: 2,
  total_minor: '1000', paid_minor: '0', returned_minor: '0', outstanding_minor: '1000',
  status: 'posted',
};

it('shows the posted receipt lines inside the purchase invoice details', async () => {
  request.mockImplementation((path: string) => {
    if (path === '/purchase-invoices/bill')
      return Promise.resolve({
        invoice: {
          id: 'bill', branch_id: 'A', currency_code: 'YER', currency_minor_scale: 2,
          lines: [{
            id: 'line-1', product_name: 'صنف مشتريات', sku: 'PUR-001', location_code: 'PUR-MAIN',
            quantity_base: '10', rejected_base: '1', unit_cost_scaled: '1005000',
            batch_number: 'PUR-LOT-1', expiry_date: '2027-01-01',
          }],
        },
      });
    return Promise.reject(new Error('unexpected ' + path));
  });
  render(
    <Editor branch="A" name="الفرع" task={{ kind: 'bill', bill }} can={() => true}
      close={vi.fn()} saved={vi.fn()} />,
  );
  expect((await screen.findAllByText('صنف مشتريات')).length).toBeGreaterThan(0);
  const line = document.querySelector('.su-line');
  expect(line?.textContent).toContain('PUR-LOT-1');
  expect(line?.textContent).toContain('PUR-MAIN');
  // Accepted quantity (10 - 1), not the received one.
  expect(line?.textContent).toContain('9');
  expect(screen.getByText(/موروثة من سند الاستلام/)).toBeTruthy();
});

it('creates and selects a supplier without losing the open invoice form', async () => {
  let suppliers: unknown[] = [];
  request.mockImplementation((path: string, options?: { method?: string; body?: unknown }) => {
    if (path === '/purchase-receipts?workspace=1')
      return Promise.resolve({
        branchId: 'A', currency: { code: 'YER', scale: 2 },
        receipts: [{ id: 'r1', receiptNumber: 'GR1', receivedAt: '2026-01-01T00:00:00.000Z', lineCount: 1, totalMinor: '1000' }],
      });
    if (path === '/suppliers?directory=1')
      return Promise.resolve({ branchId: 'A', suppliers, canManage: true, canReadInvoices: true });
    if (path === '/suppliers' && options?.method === 'POST') {
      suppliers = [{
        id: 's1', code: 'S1', name: 'مورد جديد', phone: null, email: null, address: null,
        taxNumber: null, isActive: true, createdAt: '2026-01-01T00:00:00.000Z',
      }];
      return Promise.resolve({ supplier: suppliers[0] });
    }
    return Promise.reject(new Error('unexpected ' + path));
  });
  const user = userEvent.setup();
  render(<FinanceForm branch="A" kind="invoice" bill={null} review={vi.fn()} can={() => true} />);
  await user.click(await screen.findByRole('button', { name: 'مورد جديد' }));
  expect(await screen.findByRole('dialog', { name: 'مورد جديد' })).toBeTruthy();
  await user.type(screen.getByLabelText('رمز المورد'), 's1');
  await user.type(screen.getByLabelText('اسم المورد'), 'مورد جديد');
  await user.click(screen.getByRole('button', { name: 'حفظ واختيار المورد' }));
  await waitFor(() =>
    expect(request).toHaveBeenCalledWith(
      '/suppliers',
      expect.objectContaining({
        method: 'POST',
        body: expect.objectContaining({ code: 's1', name: 'مورد جديد' }),
      }),
    ),
  );
  // The invoice form is still open and the created supplier is selected.
  await waitFor(() =>
    expect(screen.getByLabelText<HTMLSelectElement>('المورد').value).toBe('s1'),
  );
  expect(screen.getByLabelText('سند الاستلام')).toBeTruthy();
});

const receipt: Receipt = {
  id: 'draft', receivedAt: '2026-01-01T09:00:00.000Z', number: 'GR1', source: 'supplier',
  reference: null, status: 'draft', lines: [],
};
const stock: Receiving = {
  branchId: 'A', locations: [{ id: 'loc', code: 'MAIN', name: 'المخزن' }],
  currency: { code: 'YER', minorUnitScale: 2 }, quarantine: false, receipts: [receipt],
};
it('creates a product from a receiving line, effective at the receipt time', async () => {
  let created = false;
  request.mockImplementation((path: string, options?: { method?: string; body?: unknown }) => {
    if (path.startsWith('/catalog/products?'))
      return Promise.resolve({
        branchId: 'A',
        products: created
          ? [{
              id: 'p9', sku: 'NEW-1', name: 'صنف جديد', genericName: null, categoryId: null,
              baseUnitId: 'unit-tablet', trackingPolicy: 'batch_expiry_required',
              isSplittable: true, isActive: true, requiresPrescription: false,
            }]
          : [],
      });
    if (path.startsWith('/catalog/categories?'))
      return Promise.resolve({
        categories: [{
          id: 'cat', name: 'أدوية', code: 'MED', isActive: 1, parentId: null,
          trackingPolicy: 'batch_expiry_required',
        }],
      });
    if (path.startsWith('/catalog/units?'))
      return Promise.resolve({
        units: [{ id: 'unit-tablet', name: 'قرص', code: 'TAB', isActive: 1, symbol: null, precisionPolicy: 'integer' }],
      });
    if (path === '/catalog/products' && options?.method === 'POST') {
      created = true;
      return Promise.resolve({ product: { id: 'p9', sku: 'NEW-1', name: 'صنف جديد' } });
    }
    if (path === '/catalog/products/p9/units')
      return Promise.resolve({
        productId: 'p9',
        units: [{
          id: 'pu9', name: 'شريط', canPurchase: 1, validFrom: '2026-01-01T09:00:00.000Z',
          validTo: null, toBaseNumerator: '10', toBaseDenominator: '1', precisionPolicy: 'integer',
        }],
      });
    return Promise.reject(new Error('unexpected ' + path));
  });
  const user = userEvent.setup();
  render(
    <LineForm branch="A" receipt={receipt} stock={stock} review={vi.fn()} can={() => true} />,
  );
  await user.click(await screen.findByRole('button', { name: 'صنف جديد' }));
  expect(await screen.findByRole('dialog', { name: 'صنف جديد' })).toBeTruthy();
  await user.type(screen.getByLabelText('رمز الصنف SKU'), 'NEW-1');
  await user.type(screen.getByLabelText('اسم الصنف'), 'صنف جديد');
  await user.selectOptions(screen.getByLabelText('الوحدة الأساسية'), 'unit-tablet');
  await user.click(screen.getByRole('button', { name: 'حفظ واختيار الصنف' }));
  await waitFor(() =>
    expect(request).toHaveBeenCalledWith(
      '/catalog/products',
      expect.objectContaining({
        method: 'POST',
        body: expect.objectContaining({
          sku: 'NEW-1', name: 'صنف جديد', baseUnitId: 'unit-tablet',
          effectiveAt: receipt.receivedAt,
        }),
      }),
    ),
  );
  // The newly created product is selected and its purchase units are loaded.
  await waitFor(() =>
    expect(screen.getByLabelText<HTMLSelectElement>('الصنف').value).toBe('p9'),
  );
  expect(await screen.findByLabelText('وحدة الشراء')).toBeTruthy();
});
