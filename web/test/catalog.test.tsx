import { it, expect, vi, afterEach } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { displayMinor, toMinor, writer, readProduct } from '../src/catalog/model';
import { Catalog } from '../src/catalog/Catalog';
const request = vi.hoisted(() => vi.fn());
vi.mock('../src/dashboard', () => ({ api: { request } }));
afterEach(() => {
  cleanup();
  request.mockReset();
});
it('preserves currency scale, Arabic digits and integers beyond Number precision', () => {
  expect(toMinor('١٢٣٫٤٥', 2)).toBe('12345');
  expect(toMinor('۱۲۳٫۴۵', 2)).toBe('12345');
  expect(toMinor('0.1', 3)).toBe('100');
  expect(displayMinor('9', 3)).toBe('0.009');
  expect(displayMinor('7', 0)).toBe('7');
  expect(toMinor('92233720368547758.07', 2)).toBe('9223372036854775807');
  for (const value of ['-1', '1e5', '1.234', '92233720368547758.08', ''])
    expect(() => toMinor(value, 2)).toThrow();
});
it('retains key and effective time only for the same failed command', async () => {
  const save = writer('a');
  const change = {
    path: '/catalog/products/p/prices',
    method: 'POST' as const,
    body: { amountMinor: '250' },
    timed: true,
  };
  request.mockRejectedValueOnce(new Error('offline'));
  await expect(save(change)).rejects.toThrow();
  expect(request).toHaveBeenCalledTimes(1);
  await save(change);
  await save(change);
  const [first, retry, next] = request.mock.calls.map((call) => call[1]);
  expect(first.body.expectedBranchId).toBe('a');
  expect(first.body.effectiveAt).toBeTruthy();
  expect(first).toEqual(retry);
  expect(next.idempotencyKey).not.toBe(first.idempotencyKey);
});
it('rejects a detail read from another branch', async () => {
  request.mockResolvedValue({
    branchId: 'other',
    product: {
      id: 'p',
      name: 'اسم',
      sku: 'SKU',
      genericName: null,
      baseUnitId: 'u',
      categoryId: null,
      trackingPolicy: 'not_tracked',
      isSplittable: 1,
      requiresPrescription: false,
      isActive: true,
      canManageLifecycle: false,
      hasInventoryHistory: false,
    },
    units: [],
    barcodes: [],
    prices: [],
    currencies: [],
  });
  await expect(readProduct('p', 'a')).rejects.toThrow('تغيّر');
});
it('supports barcode submission with leading zeros and hides creation for readers', async () => {
  const user = userEvent.setup();
  request.mockImplementation(async (path) => {
    if (path.includes('/barcodes/')) throw new Error('لم يتم العثور');
    return { categories: [], units: [], branchId: 'a', products: [] };
  });
  render(
    <Catalog
      branchId="a"
      workspace={{
        activeBranchId: 'a',
        branches: [],
        name: '',
        role: '',
        pages: [],
        canAddProduct: false,
        canAdjust: false,
        canPrice: false,
        canPublish: false,
        data: null,
      }}
    />,
  );
  expect(screen.queryByText('إضافة صنف')).toBeNull();
  await user.type(screen.getByLabelText('الباركود'), '00123');
  await user.click(screen.getByLabelText('بحث بالباركود'));
  expect(request).toHaveBeenCalledWith('/catalog/barcodes/00123');
  expect(await screen.findByRole('alert')).toBeTruthy();
});

it('shows separated product details, accessible section controls and barcode replacement consent', async () => {
  const { Editor } = await import('../src/catalog/Editor');
  const original = HTMLDialogElement.prototype.showModal;
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  request.mockResolvedValue({
    branchId: 'a',
    product: {
      id: 'p', name: 'دواء', sku: 'MP-003', genericName: 'Medicine', categoryId: null,
      baseUnitId: 'u', trackingPolicy: 'not_tracked', isSplittable: 0, isActive: true,
      requiresPrescription: true, canManageLifecycle: false, hasInventoryHistory: false,
    },
    units: [{ id: 'pu', name: 'علبة', unitId: 'u', versionNo: 1, toBaseNumerator: '1', toBaseDenominator: '1', canPurchase: 1, canSell: 1, validTo: null }],
    barcodes: [], prices: [], currencies: [],
  });
  try {
    render(<Editor access={{ manage: true, price: true, branchId: 'a', branchName: 'الفرع' }} tax={{ categories: [], units: [] }} target={{ kind: 'products', id: 'p' }} close={() => {}} saved={() => {}} />);
    expect(await screen.findByText('MP-003')).toBeTruthy();
    expect(screen.getByText('الاسم العلمي')).toBeTruthy();
    expect(screen.getByText('Medicine')).toBeTruthy();
    expect(screen.getByRole('group', { name: 'أقسام الصنف' })).toBeTruthy();
    expect(screen.getByText('اسحب لعرض بقية الأقسام ←')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'الباركود' }));
    expect(screen.getByLabelText('أوافق على استبدال الربط السابق لهذا الباركود إن وُجد.').hasAttribute('required')).toBe(true);
  } finally {
    HTMLDialogElement.prototype.showModal = original;
  }
});

it('offers an optional wholesale price in dark/light dialog and posts to the separate wholesale book', async () => {
  const { Editor } = await import('../src/catalog/Editor');
  const original = HTMLDialogElement.prototype.showModal;
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  const user = userEvent.setup();
  request.mockImplementation(async (path: string) => {
    if (path === '/catalog/products/p') return {
      branchId: 'a',
      product: {
        id: 'p', name: 'دواء', sku: 'MP-009', genericName: null, categoryId: null,
        baseUnitId: 'u', trackingPolicy: 'not_tracked', isSplittable: 1, isActive: true,
        requiresPrescription: false, canManageLifecycle: false, hasInventoryHistory: false,
      },
      units: [{ id: 'pu', name: 'علبة', unitId: 'u', versionNo: 1, toBaseNumerator: '1', toBaseDenominator: '1', canPurchase: 1, canSell: 1, validTo: null }],
      barcodes: [],
      prices: [{ unitName: 'علبة', currencyCode: 'YER', minorUnitScale: 2, amountMinor: '5000', source: 'global' }],
      wholesalePrices: [{ unitName: 'علبة', currencyCode: 'YER', minorUnitScale: 2, amountMinor: '3200' }],
      currencies: [{ code: 'YER', name: 'ريال يمني', minorUnitScale: 2 }],
    };
    return {};
  });
  try {
    render(<Editor access={{ manage: true, price: true, branchId: 'a', branchName: 'الفرع' }} tax={{ categories: [], units: [] }} target={{ kind: 'products', id: 'p' }} close={() => {}} saved={() => {}} />);
    expect(await screen.findByText('32.00 ر.ي')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'التسعير' }));
    expect(screen.getByRole('option', { name: 'سعر الجملة للصيادلة الشركاء' })).toBeTruthy();
    expect(screen.getByRole('dialog')).toBeTruthy();
    await user.selectOptions(screen.getByLabelText('نطاق السعر'), 'wholesale');
    await user.type(screen.getByLabelText('السعر بالعملة المحددة'), '45.00');
    await user.click(screen.getByRole('button', { name: 'حفظ' }));
    // 3200 -> 4500 is a price change: compare old and new before writing.
    const compare = await screen.findByRole('alertdialog', { name: 'مقارنة السعر القديم بالجديد' });
    expect(compare.textContent).toContain('32.00');
    expect(compare.textContent).toContain('45.00');
    expect(compare.textContent).toContain('+40.6%');
    await user.click(within(compare).getByRole('button', { name: 'تأكيد السعر الجديد' }));
    await waitFor(() => expect(request).toHaveBeenCalledWith(
      '/catalog/products/p/wholesale-prices',
      expect.objectContaining({ method: 'POST', body: expect.objectContaining({ amountMinor: '4500', currencyCode: 'YER' }) }),
    ));
  } finally {
    HTMLDialogElement.prototype.showModal = original;
  }
});

const managed = {
  branchId: 'a',
  product: {
    id: 'p', name: 'دواء', sku: 'MP-010', genericName: null, categoryId: null,
    baseUnitId: 'u', trackingPolicy: 'batch_expiry_required', isSplittable: 1, isActive: true,
    requiresPrescription: false, canManageLifecycle: true, hasInventoryHistory: false,
  },
  units: [{ id: 'pu', name: 'علبة', unitId: 'u', versionNo: 1, toBaseNumerator: '1', toBaseDenominator: '1', canPurchase: 1, canSell: 1, validTo: null }],
  barcodes: [{ id: 'b1', code: '123456', productUnitId: 'pu', isPrimary: 1 }],
  prices: [],
  wholesalePrices: [],
  currencies: [{ code: 'YER', name: 'ريال يمني', minorUnitScale: 2 }],
};
it('asks with a destructive confirmation before archiving a product', async () => {
  const { Editor } = await import('../src/catalog/Editor');
  const original = HTMLDialogElement.prototype.showModal;
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  request.mockImplementation(async (path: string) => {
    if (path === '/catalog/products/p') return managed;
    return {};
  });
  const user = userEvent.setup();
  try {
    render(<Editor access={{ manage: true, price: true, branchId: 'a', branchName: 'الفرع' }} tax={{ categories: [], units: [] }} target={{ kind: 'products', id: 'p' }} close={() => {}} saved={() => {}} />);
    await screen.findByText('دفعة وصلاحية');
    await user.click(screen.getByRole('button', { name: 'الحالة' }));
    await user.click(screen.getByRole('checkbox', { name: /أؤكد إيقاف دواء/ }));
    await user.click(screen.getByRole('button', { name: 'أرشفة الصنف' }));
    const confirm = await screen.findByRole('alertdialog', { name: 'أرشفة الصنف' });
    expect(confirm.textContent).toContain('لن تظهر في المتاجر');
    await user.click(within(confirm).getByRole('button', { name: 'أرشفة الصنف' }));
    await waitFor(() => expect(request).toHaveBeenCalledWith(
      '/catalog/products/p/status',
      expect.objectContaining({ method: 'PATCH', body: expect.objectContaining({ isActive: false }) }),
    ));
  } finally {
    HTMLDialogElement.prototype.showModal = original;
  }
});

it('names the previous unit before moving an existing barcode', async () => {
  const { Editor } = await import('../src/catalog/Editor');
  const original = HTMLDialogElement.prototype.showModal;
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  request.mockImplementation(async (path: string) => {
    if (path === '/catalog/products/p') return managed;
    return {};
  });
  const user = userEvent.setup();
  try {
    render(<Editor access={{ manage: true, price: true, branchId: 'a', branchName: 'الفرع' }} tax={{ categories: [], units: [] }} target={{ kind: 'products', id: 'p' }} close={() => {}} saved={() => {}} />);
    await screen.findByText('دفعة وصلاحية');
    await user.click(screen.getByRole('button', { name: 'الباركود' }));
    await user.type(screen.getByLabelText('رمز الباركود'), '123456');
    await user.click(screen.getByLabelText('أوافق على استبدال الربط السابق لهذا الباركود إن وُجد.'));
    await user.click(screen.getByRole('button', { name: 'حفظ' }));
    const confirm = await screen.findByRole('alertdialog', { name: 'استبدال ربط الباركود' });
    expect(confirm.textContent).toContain('123456');
    expect(confirm.textContent).toContain('علبة');
    await user.click(within(confirm).getByRole('button', { name: 'نقل الربط' }));
    await waitFor(() => expect(request).toHaveBeenCalledWith(
      '/catalog/products/p/barcodes',
      expect.objectContaining({ method: 'POST', body: expect.objectContaining({ code: '123456' }) }),
    ));
  } finally {
    HTMLDialogElement.prototype.showModal = original;
  }
});
