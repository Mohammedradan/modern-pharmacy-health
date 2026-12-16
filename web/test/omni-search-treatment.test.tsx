import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Workspace } from '../src/dashboard';
const mocks = vi.hoisted(() => ({ request: vi.fn(), queue: vi.fn(), customers: vi.fn() }));
vi.mock('../src/dashboard', () => ({ api: { request: mocks.request } }));
vi.mock('../src/dispatch/model', () => ({ readQueue: mocks.queue }));
vi.mock('../src/directory/model', () => ({ customerList: mocks.customers }));
import { OmniSearch, searchRecords } from '../src/search/OmniSearch';
import { setSearchIntent, takeSearchIntent } from '../src/search/intent';
const workspace: Workspace = { viewerId: 'u', name: 'موظف', role: 'صيدلي', activeBranchId: 'b', branches: [{id:'b',code:'B',name:'فرع'}], permissions: [], canAdjust: false, canAddProduct: false, canPrice: false, canPublish: false, data: null, pages: [{path:'/app/catalog',label:'دليل الأصناف',icon:'catalog'}, {path:'/app/orders',label:'الطلبات',icon:'orders'}] };
const product = { id:'p', name:'باراسيتامول', sku:'P01', genericName:'مادة', categoryId:null, baseUnitId:'u', trackingPolicy:'not_tracked', isSplittable:false, isActive:true, requiresPrescription:false };
afterEach(() => { cleanup(); vi.clearAllMocks(); setSearchIntent(''); });
it('searches only permitted sources and verifies the active branch', async () => {
  mocks.request.mockResolvedValue({ branchId:'b', products:[product] });
  mocks.queue.mockResolvedValue({ rows:[{ orderNumber:'ORD-123' }] });
  const result = await searchRecords('بارا', workspace);
  expect(result.items.map((item) => item.title)).toEqual(['باراسيتامول','ORD-123']);
  expect(mocks.customers).not.toHaveBeenCalled();
  mocks.request.mockResolvedValue({ branchId:'other', products:[product] });
  const stale = await searchRecords('بارا', workspace);
  expect(stale.items.map((item) => item.title)).toEqual(['ORD-123']);
  expect(stale.incomplete).toBe(true);
});
it('clears old records when the branch changes and opens via Ctrl K', async () => {
  mocks.request.mockResolvedValue({ branchId:'b', products:[product] });
  mocks.queue.mockResolvedValue({rows:[]});
  const user = userEvent.setup();
  const ui = render(<OmniSearch workspace={workspace} enabled />);
  await user.keyboard('{Control>}k{/Control}');
  const input = screen.getByRole('searchbox', {name:'بحث شامل'});
  expect(document.activeElement).toBe(input);
  await user.type(input, 'بارا');
  await screen.findByText('باراسيتامول');
  ui.rerender(<OmniSearch workspace={{...workspace, activeBranchId:'other'}} enabled={false} />);
  await waitFor(() => expect(screen.queryByText('باراسيتامول')).toBeNull());
});
it('keeps the one-shot handoff out of the URL and scoped to its destination', () => {
  const before = location.href;
  setSearchIntent('/app/orders', 'ORD-123', 'u', 'b');
  expect(takeSearchIntent('/app/catalog', 'u', 'b')).toBe('');
  expect(takeSearchIntent('/app/orders', 'u', 'b')).toBe('ORD-123');
  expect(takeSearchIntent('/app/orders', 'u', 'b')).toBe('');
  expect(location.href).toBe(before);
});

it('drops a pending handoff if the user or branch changed', () => {
  setSearchIntent('/app/orders', 'ORD-123', 'u', 'b');
  expect(takeSearchIntent('/app/orders', 'u', 'other')).toBe('');
  setSearchIntent('/app/orders', 'ORD-123', 'u', 'b');
  expect(takeSearchIntent('/app/orders', 'other', 'b')).toBe('');
});

it('supports arrow-key movement between the search field and results', async () => {
  mocks.request.mockResolvedValue({ branchId:'b', products:[product] });
  mocks.queue.mockResolvedValue({ rows:[] });
  const user = userEvent.setup();
  render(<OmniSearch workspace={workspace} enabled />);
  const input = screen.getByRole('searchbox', { name:'بحث شامل' });
  await user.type(input, 'بارا');
  const result = await screen.findByText('باراسيتامول');
  await user.keyboard('{ArrowDown}');
  expect(document.activeElement).toBe(result.closest('a'));
  await user.keyboard('{ArrowUp}');
  expect(document.activeElement).toBe(input);
  expect(input.getAttribute('aria-expanded')).toBe('true');
});

it('does not reuse search results after the permission set changes', async () => {
  mocks.request.mockResolvedValue({ branchId:'b', products:[product] });
  mocks.queue.mockResolvedValue({ rows:[] });
  const user = userEvent.setup();
  const ui = render(<OmniSearch workspace={workspace} enabled />);
  const input = screen.getByRole('searchbox', { name:'بحث شامل' });
  await user.type(input, 'بارا');
  await screen.findByText('باراسيتامول');
  ui.rerender(<OmniSearch workspace={{ ...workspace, permissions:['orders.read'], pages:[{path:'/app/dashboard',label:'الرئيسية',icon:'dashboard'}] }} enabled />);
  await waitFor(() => expect(screen.queryByText('باراسيتامول')).toBeNull());
});

it('validates barcode search against the active branch catalog before showing a hit', async () => {
  mocks.request.mockImplementation((path: string) => {
    if (path.startsWith('/catalog/products?')) return Promise.resolve({ branchId:'b', products:[] });
    if (path === '/catalog/barcodes/ABC12345') return Promise.resolve({ barcode:{ product:{ id:'p', name:'دواء', sku:'P01' } } });
    if (path === '/catalog/products/p') return Promise.resolve({
      branchId:'b',
      product:{ id:'p', name:'دواء', sku:'P01', isActive:true, requiresPrescription:false },
    });
    throw new Error('unexpected request: ' + path);
  });
  const onlyCatalog: Workspace = { ...workspace, pages:[{path:'/app/catalog',label:'دليل الأصناف',icon:'catalog'}] };
  const result = await searchRecords('ABC12345', onlyCatalog);
  expect(result.items.map((item) => item.title)).toEqual(['دواء']);

  mocks.request.mockImplementation((path: string) => {
    if (path.startsWith('/catalog/products?')) return Promise.resolve({ branchId:'b', products:[] });
    if (path === '/catalog/barcodes/ABC12345') return Promise.resolve({ barcode:{ product:{ id:'p', name:'دواء', sku:'P01' } } });
    if (path === '/catalog/products/p') return Promise.resolve({
      branchId:'other',
      product:{ id:'p', name:'دواء', sku:'P01', isActive:true, requiresPrescription:false },
    });
    throw new Error('unexpected request: ' + path);
  });
  const mismatched = await searchRecords('ABC12345', onlyCatalog);
  expect(mismatched.items).toEqual([]);
});

it('searches branch-scoped treatment requests and opens the selected request directly', async () => {
  mocks.request.mockImplementation((path: string) => {
    if (path.startsWith('/treatment-requests?')) return Promise.resolve({
      requests: [{
        id: 'treatment-1',
        branchId: 'b',
        requestType: 'medicine_name',
        customerName: 'عميل البحث',
        medicineName: 'دواء تجريبي',
        createdAt: '2026-12-17T09:00:00.000Z',
      }],
    });
    throw new Error('unexpected request: ' + path);
  });
  const staff: Workspace = {
    ...workspace,
    permissions: ['treatment_requests.read'],
    pages: [{path:'/app/review',label:'المراجعات',icon:'chat'}],
  };
  const result = await searchRecords('دواء', staff);
  expect(result.items).toEqual([{
    path: '/app/review?request=treatment-1#treatment',
    title: 'عميل البحث',
    detail: 'طلب علاج · طلب دواء',
    icon: 'chat',
  }]);
});
