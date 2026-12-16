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

it('does not retain results when permissions change for the same user and branch', async () => {
  mocks.request.mockResolvedValue({ branchId:'b', products:[product] });
  mocks.queue.mockResolvedValue({ rows:[] });
  const user = userEvent.setup();
  const authorized = {...workspace, permissions:['catalog.product.read']};
  const ui = render(<OmniSearch workspace={authorized} enabled />);
  const input = screen.getByRole('searchbox', {name:'بحث شامل'});
  await user.type(input, 'بارا');
  await screen.findByText('باراسيتامول');
  ui.rerender(<OmniSearch workspace={{...authorized, permissions:['orders.read'], pages:[{path:'/app/orders',label:'الطلبات',icon:'orders'}]}} enabled />);
  await waitFor(() => expect(screen.queryByText('باراسيتامول')).toBeNull());
});

it('supports Meta K and arrow-key navigation through result links', async () => {
  mocks.request.mockResolvedValue({ branchId:'b', products:[product] });
  mocks.queue.mockResolvedValue({rows:[]});
  const user = userEvent.setup();
  render(<OmniSearch workspace={workspace} enabled />);
  await user.keyboard('{Meta>}k{/Meta}');
  const input = screen.getByRole('searchbox', {name:'بحث شامل'});
  await user.type(input, 'بارا');
  await screen.findByText('باراسيتامول');
  await user.keyboard('{ArrowDown}');
  expect(document.activeElement?.textContent).toContain('باراسيتامول');
  await user.keyboard('{ArrowUp}');
  expect(document.activeElement).toBe(input);
});
