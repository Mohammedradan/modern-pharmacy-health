import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { cartKey, clearCart, markCartPending, readCart, saveCart } from '../src/pos/cart-storage';
import type { Row } from '../src/pos/model';
const request = vi.hoisted(() => vi.fn());
vi.mock('../src/dashboard', () => ({ api: { request } }));
import { Counter } from '../src/pos/Counter';
const row: Row = { productId: 'p', productUnitId: 'unit', quantity: '2', name: 'دواء', unitName: 'علبة', currencyCode: 'YER', minorUnitScale: 2, amountMinor: '1200' };
const ctx = { viewerId: 'u', branch: 'b', name: 'الفرع', permissions: [] };
const detail = { branchId: 'b', product: { id: 'p', name: 'دواء', isActive: true, requiresPrescription: false }, prices: [{ ...row, amountMinor: '1500' }], units: [{ id: 'unit', canSell: 1, validFrom: '2020-01-01', validTo: null }] };
afterEach(() => { cleanup(); localStorage.clear(); request.mockReset(); vi.restoreAllMocks(); });
it('stores only product and quantity under the current user and branch', () => {
  saveCart('u', 'b', [row]);
  const raw = localStorage.getItem(cartKey('u', 'b'))!;
  const stored = JSON.parse(raw);
  expect(stored).not.toHaveProperty('name');
  expect(stored).not.toHaveProperty('unitName');
  expect(stored).not.toHaveProperty('currencyCode');
  expect(stored).not.toHaveProperty('amountMinor');
  expect(stored.items).toEqual([{ productId: 'p', productUnitId: 'unit', quantity: '2' }]);
  expect(raw).not.toContain('دواء');
  expect(readCart('other', 'b')).toBeNull();
  expect(readCart('u', 'other')).toBeNull();
  expect(readCart('u', 'b')).toMatchObject({state:'draft', items:[{productId:'p',productUnitId:'unit',quantity:'2'}]});
  markCartPending('u', 'b');
  expect(readCart('u', 'b')).toEqual({ state: 'pending' });
  clearCart('u', 'b');
  expect(readCart('u', 'b')).toBeNull();
});
it('revalidates product and price on restoration and blocks a lost response from being replayed', async () => {
  saveCart('u', 'b', [row]);
  request.mockImplementation((path: string) => {
    if (path === '/catalog/products/p') return Promise.resolve(detail);
    if (path.startsWith('/catalog/products?')) return Promise.resolve({ branchId:'b', products:[] });
    if (path === '/sales') return Promise.reject(new Error('lost response'));
    throw new Error('unexpected request');
  });
  render(<Counter ctx={ctx} open={vi.fn()} />);
  await screen.findByDisplayValue('2');
  expect(screen.getByText(/15\.00 ر\.ي/)).toBeTruthy();
  await userEvent.click(screen.getByRole('button', {name:'حفظ المسودة ومراجعتها'}));
  await screen.findByText(/قد تكون مسودة البيع قد حُفظت/);
  expect(readCart('u', 'b')).toEqual({state:'pending'});
  expect(request.mock.calls.filter(([path]) => path === '/sales')).toHaveLength(1);
  cleanup();
  render(<Counter ctx={ctx} open={vi.fn()} />);
  await screen.findByText(/قد تكون مسودة البيع قد حُفظت/);
  expect(request.mock.calls.filter(([path]) => path === '/sales')).toHaveLength(1);
});
it('does not discard a saved basket when revalidation is unavailable', async () => {
  saveCart('u', 'b', [row]);
  request.mockRejectedValue(new Error('offline'));
  render(<Counter ctx={ctx} open={vi.fn()} />);
  await screen.findByText(/تعذّرت مراجعة السلة المحفوظة/);
  await waitFor(() => expect(readCart('u', 'b')?.state).toBe('draft'));
});

it('blocks restoration when another tab changes the same user and branch cart', async () => {
  saveCart('u', 'b', [row]);
  request.mockImplementation((path: string) => {
    if (path === '/catalog/products/p') return Promise.resolve(detail);
    if (path.startsWith('/catalog/products?')) return Promise.resolve({ branchId:'b', products:[] });
    throw new Error('unexpected request');
  });
  render(<Counter ctx={ctx} open={vi.fn()} />);
  await screen.findByDisplayValue('2');
  window.dispatchEvent(new StorageEvent('storage', { key: cartKey('other-user', 'b') }));
  expect(screen.queryByText(/تغيّرت السلة في تبويب آخر/)).toBeNull();
  window.dispatchEvent(new StorageEvent('storage', { key: cartKey('u', 'b') }));
  await screen.findByText(/تغيّرت السلة في تبويب آخر/);
});

it('handles blocked browser storage without allowing a sale submission', async () => {
  saveCart('u', 'b', [row]);
  request.mockImplementation((path: string) => {
    if (path === '/catalog/products/p') return Promise.resolve(detail);
    if (path.startsWith('/catalog/products?')) return Promise.resolve({ branchId:'b', products:[] });
    throw new Error('a blocked cart must not send a sale');
  });
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('Storage disabled', 'SecurityError');
  });
  render(<Counter ctx={ctx} open={vi.fn()} />);
  await screen.findByDisplayValue('2');
  await screen.findByText(/تعذّر حفظ السلة محليًا/);
  expect((screen.getByRole('button', { name:/حفظ المسودة ومراجعتها/ }) as HTMLButtonElement).disabled).toBe(true);
  expect(request.mock.calls.some(([path]) => path === '/sales')).toBe(false);
});
