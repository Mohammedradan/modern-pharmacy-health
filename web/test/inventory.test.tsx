import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { InventoryPage } from '../src/inventory/InventoryPage';
import { prepare, movements, readStock, type Draft, type Stock } from '../src/inventory/model';
import { writer } from '../src/command';
const request = vi.hoisted(() => vi.fn());
vi.mock('../src/dashboard', () => ({ api: { request } }));
afterEach(() => {
  cleanup();
  request.mockReset();
});
const item = {
  product_id: 'p',
  sku: 'MP-01',
  product_name: 'منتج',
  batch_number: 'L1',
  expiry_date: null,
  is_expired: false,
  on_hand_base: '9007199254740995',
  reserved_base: '2',
  available_base: '9007199254740993',
};
const data: Stock = {
  branchId: 'a',
  asOf: '2026-12-13',
  locations: ['A', 'B'].map((id) => ({ id, code: id, name: id, type: 'saleable' })),
  balances: [
    {
      ...item,
      location_id: 'A',
      location_code: 'A',
      location_name: 'A',
      batch_id: 'lot',
      batch_status: 'active',
    },
  ],
  batches: [{ ...item, id: 'lot', unit: 'قرص', received_at: '2026-01-01', status: 'active' }],
  alerts: { lowStockBase: 10, expiryDays: 30, lowStock: 0, nearExpiry: 0, alerts: [] },
};
const draft: Draft = {
  op: 'transfer',
  batchId: 'lot',
  locationId: 'A',
  destination: 'B',
  reason: 'توزيع',
  quantity: '٣',
};
it('reviews exact base units and never consumes reserved stock', () => {
  const { review, change } = prepare(data, { ...draft, quantity: item.available_base });
  expect(review).toContain('A: من 9007199254740995 إلى 2');
  expect(change.body.quantityBase).toBe(item.available_base);
  expect(prepare(data, { ...draft, quantity: '۳' }).change.body.quantityBase).toBe('3');
  for (const quantity of ['9007199254740994', '0', '1.1', '1e2', '-1'])
    expect(() => prepare(data, { ...draft, quantity })).toThrow();
  expect(prepare(data, { ...draft, op: 'gain' }).change.body).toMatchObject({
    quantityBase: '3',
    locationId: 'A',
    direction: 'gain',
  });
});
it('blocks unsafe transfers and status changes', () => {
  for (const patch of [{ reason: ' ' }, { destination: 'A' }, { op: 'block' as const }])
    expect(() => prepare(data, { ...draft, ...patch })).toThrow();
  const held = structuredClone(data);
  held.locations[0]!.type = 'quarantine';
  expect(() => prepare(held, draft)).toThrow(/الحجر/);
  held.batches[0]!.status = 'blocked';
  held.batches[0]!.is_expired = true;
  expect(() => prepare(held, { ...draft, op: 'unblock' })).toThrow();
});
it('reuses the branch-bound transfer key only on explicit retry', async () => {
  const write = writer('a');
  const { change } = prepare(data, draft);
  request.mockRejectedValueOnce(new Error('network'));
  await expect(write(change)).rejects.toThrow();
  expect(request).toHaveBeenCalledTimes(1);
  await write(change);
  await write(change);
  const [first, retry, next] = request.mock.calls;
  expect(first).toEqual([
    '/inventory/transfers',
    expect.objectContaining({
      body: expect.objectContaining({
        expectedBranchId: 'a',
        quantityBase: '3',
        fromLocationId: 'A',
        toLocationId: 'B',
      }),
    }),
  ]);
  expect(retry).toEqual(first);
  expect(next![1].idempotencyKey).not.toBe(first![1].idempotencyKey);
});
it('rejects stale snapshots and stale movement pages', async () => {
  request.mockResolvedValueOnce(data).mockResolvedValueOnce({ branchId: 'a', rows: [], hasMore: false });
  await expect(readStock('b')).rejects.toThrow(/الفرع/);
  await expect(movements('b', 'x&y', 'A', 'transfer', 2)).rejects.toThrow(/الفرع/);
  expect(request.mock.calls[1]![0]).toContain('search=x%26y&location=A&type=transfer&offset=12');
});
it('shows inventory without write controls for a reader', async () => {
  request.mockResolvedValueOnce(data);
  render(<InventoryPage branchId="a" branchName="فرع" canAdjust={false} />);
  expect(await screen.findByText('9,007,199,254,740,993')).toBeTruthy();
  expect(screen.queryByRole('button', { name: /تحويل|تسوية/ })).toBeNull();
});

it('groups eligible active stock batches into FEFO expiry windows', async () => {
  const batches = [
    { ...data.batches[0]!, id: 'urgent', sku: 'U-1', product_name: 'صنف عاجل', expiry_date: '2026-12-20' },
    { ...data.batches[0]!, id: 'soon', sku: 'S-1', product_name: 'صنف قريب', expiry_date: '2027-01-25' },
    { ...data.batches[0]!, id: 'planned', sku: 'P-1', product_name: 'صنف لاحق', expiry_date: '2027-03-01' },
    { ...data.batches[0]!, id: 'empty', sku: 'E-1', product_name: 'صنف بلا رصيد', expiry_date: '2026-12-18', available_base: '0' },
    { ...data.batches[0]!, id: 'blocked', sku: 'B-1', product_name: 'صنف محظور', expiry_date: '2026-12-18', status: 'blocked' as const },
  ];
  request.mockResolvedValueOnce({ ...data, batches });
  render(<InventoryPage branchId="a" branchName="فرع" canAdjust={false} />);
  expect(await screen.findByText('رادار الصلاحية')).toBeTruthy();
  expect(screen.getByText('3 دفعات خلال 90 يومًا')).toBeTruthy();
  expect(screen.getByText('خلال 30 يومًا')).toBeTruthy();
  expect(screen.getByText('31–60 يومًا')).toBeTruthy();
  expect(screen.getByText('61–90 يومًا')).toBeTruthy();
  expect(screen.getByText('7 أيام')).toBeTruthy();
  expect(screen.getByText('43 يومًا')).toBeTruthy();
  expect(screen.getByText('78 يومًا')).toBeTruthy();
  expect(screen.getAllByText('9,007,199,254,740,993 قرص')).toHaveLength(3);
  expect(screen.queryByText('صنف بلا رصيد')).toBeNull();
  expect(screen.queryByText('صنف محظور')).toBeNull();
});

it('uses correct Arabic location-count forms and disables transfer with one active location', async () => {
  const oneLocation = { ...data, locations: [data.locations[0]!] };
  request.mockResolvedValueOnce(oneLocation);
  render(<InventoryPage branchId="a" branchName="فرع" canAdjust />);
  expect(await screen.findByText(/موقع نشط واحد/)).toBeTruthy();
  expect((screen.getByRole('button', { name: 'تحويل مخزون' }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole('button', { name: 'تحويل' }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText('يلزم موقعان نشطان في الفرع لإجراء تحويل.')).toBeTruthy();
});


it('summarizes applied inventory filters and supports individual and full clearing', async () => {
  request.mockResolvedValueOnce(data);
  render(<InventoryPage branchId="a" branchName="فرع" canAdjust={false} />);
  expect(await screen.findByText('لا توجد فلاتر مطبقة')).toBeTruthy();

  const search = screen.getByRole('searchbox', { name: 'بحث في المخزون' }) as HTMLInputElement;
  fireEvent.change(search, { target: { value: 'MP-01' } });
  fireEvent.change(screen.getByRole('combobox', { name: 'موقع التخزين' }), { target: { value: 'A' } });
  fireEvent.change(screen.getByRole('combobox', { name: 'نوع السجل' }), { target: { value: 'active' } });

  const searchChip = screen.getByRole('button', { name: 'إزالة فلتر البحث' });
  expect(searchChip.textContent).toContain('البحث: MP-01');
  expect(screen.getByRole('button', { name: 'إزالة فلتر الموقع' }).textContent).toContain('الموقع: A · A');
  expect(screen.getByRole('button', { name: 'إزالة فلتر الحالة' }).textContent).toContain('الحالة: نشط');

  fireEvent.click(searchChip);
  expect(search.value).toBe('');
  expect(screen.queryByRole('button', { name: 'إزالة فلتر البحث' })).toBeNull();
  expect(screen.getByRole('button', { name: 'إزالة فلتر الموقع' })).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'مسح الفلاتر' }));
  expect(await screen.findByText('لا توجد فلاتر مطبقة')).toBeTruthy();
  expect((screen.getByRole('combobox', { name: 'موقع التخزين' }) as HTMLSelectElement).value).toBe('');
  expect((screen.getByRole('combobox', { name: 'نوع السجل' }) as HTMLSelectElement).value).toBe('');
  expect(screen.queryByRole('button', { name: 'مسح الفلاتر' })).toBeNull();
});


it('keeps long movement locations and references accessible in the mobile card layout', async () => {
  const movementId = 'MOV-2026-' + 'A'.repeat(48);
  const origin = 'موقع التخزين الرئيسي للقسم الشرقي والرفوف العلوية';
  const destination = 'موقع الصرف الخارجي للفرع والمخزن الملحق';
  const reason = 'نقل رصيد بين المواقع بعد مراجعة الطلب التشغيلي والتحقق من الكمية المتاحة.';
  request
    .mockResolvedValueOnce(data)
    .mockResolvedValueOnce({
      branchId: 'a',
      hasMore: false,
      rows: [{
        id: 'movement-row',
        movementId,
        type: 'transfer',
        postedAt: '2026-12-18T08:30:00.000Z',
        reason,
        name: 'صنف مرجعي طويل',
        sku: 'MP-REF-01',
        batchNumber: 'LOT-REF-01',
        unit: 'قرص',
        origin,
        destination,
        quantity: '9007199254740993',
      }],
    });

  render(<InventoryPage branchId="a" branchName="فرع" canAdjust={false} />);
  await screen.findByText('رادار الصلاحية');
  fireEvent.click(screen.getByRole('button', { name: 'الحركات' }));

  expect(await screen.findByText(movementId)).toBeTruthy();
  expect(screen.getByText(origin)).toBeTruthy();
  expect(screen.getByText(destination)).toBeTruthy();
  expect(screen.getByText('9,007,199,254,740,993 قرص')).toBeTruthy();

  const region = screen.getByRole('region', { name: 'جدول بنود الحركات المرحلة' });
  expect(region.parentElement?.className).toContain('stock-movement-history');
  const reference = screen.getByText('عرض');
  fireEvent.click(reference);
  expect((reference.parentElement as HTMLDetailsElement).open).toBe(true);
  expect(screen.getByText(reason)).toBeTruthy();
});


it('keeps inventory sections easy to identify and switch between', async () => {
  history.replaceState(null, '', window.location.pathname);
  request.mockResolvedValueOnce(data);
  render(<InventoryPage branchId="a" branchName="فرع" canAdjust={false} />);
  await screen.findByText('رادار الصلاحية');

  const tabs = screen.getByRole('group', { name: 'أقسام المخزون' });
  expect(tabs).toBeTruthy();
  const balances = screen.getByRole('button', { name: 'الأرصدة' });
  const batches = screen.getByRole('button', { name: 'الدفعات' });
  const alerts = screen.getByRole('button', { name: 'التنبيهات' });

  expect(balances.getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(batches);
  expect(batches.getAttribute('aria-pressed')).toBe('true');
  expect(balances.getAttribute('aria-pressed')).toBe('false');
  expect(window.location.hash).toBe('#batches');

  fireEvent.click(alerts);
  expect(alerts.getAttribute('aria-pressed')).toBe('true');
  expect(batches.getAttribute('aria-pressed')).toBe('false');
  expect(window.location.hash).toBe('#alerts');
});
