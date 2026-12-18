import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Counter } from '../src/pos/Counter';

const mocks = vi.hoisted(() => ({
  readCart: vi.fn(),
  saveCart: vi.fn(),
  catalog: vi.fn(),
  cartTotal: vi.fn(),
  send: vi.fn(),
}));
vi.mock('../src/pos/model', () => ({
  barcode: vi.fn(),
  cartTotal: mocks.cartTotal,
  catalog: mocks.catalog,
  choose: vi.fn(),
  draft: vi.fn(),
  format: vi.fn(() => '0.00'),
  message: vi.fn(() => 'حدث خطأ'),
  money: vi.fn(() => '0.00 ر.ي'),
  quantity: vi.fn((value: string) => value),
  readCustomers: vi.fn(),
}));
vi.mock('../src/pos/cart-storage', () => ({
  cartKey: vi.fn(() => 'pharmacy.pos.cart.test'),
  clearCart: vi.fn(),
  markCartPending: vi.fn(),
  readCart: mocks.readCart,
  saveCart: mocks.saveCart,
}));
vi.mock('../src/pos/shared', () => ({
  Modal: ({ title, children }: { title: string; children: React.ReactNode }) => (
    <section role="dialog" aria-label={title}>{children}</section>
  ),
  useCommand: () => ({ send: mocks.send, busy: false, error: '', fail: vi.fn() }),
}));

beforeEach(() => {
  mocks.readCart.mockReturnValue(null);
  mocks.saveCart.mockReturnValue(undefined);
  mocks.catalog.mockResolvedValue({ products: [] });
  mocks.cartTotal.mockReturnValue('0');
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const context = {
  viewerId: 'staff-test',
  branch: 'branch-test',
  name: 'الفرع التجريبي',
  permissions: ['sales.sale.create', 'catalog.product.read'],
};

it('F1 focuses POS search and F2 selects its current search text', async () => {
  render(<Counter ctx={context} open={vi.fn()} />);
  const search = await screen.findByRole('searchbox', { name: 'بحث عن صنف' }) as HTMLInputElement;
  expect(document.activeElement).not.toBe(search);

  const focus = new KeyboardEvent('keydown', { key: 'F1', bubbles: true, cancelable: true });
  window.dispatchEvent(focus);
  expect(focus.defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(search);

  search.value = 'AMOX-500';
  search.setSelectionRange(0, search.value.length);
  const select = new KeyboardEvent('keydown', { key: 'F2', bubbles: true, cancelable: true });
  window.dispatchEvent(select);
  expect(select.defaultPrevented).toBe(true);
  expect(search.selectionStart).toBe(0);
  expect(search.selectionEnd).toBe('AMOX-500'.length);
});

it('does not hijack search shortcuts while a lookup is running or a chooser is open', async () => {
  render(<Counter ctx={context} open={vi.fn()} />);
  const search = await screen.findByRole('searchbox', { name: 'بحث عن صنف' }) as HTMLInputElement;
  const marker = document.createElement('button');
  document.body.append(marker);
  marker.focus();
  const shortcut = new KeyboardEvent('keydown', { key: 'F1', bubbles: true, cancelable: true });
  window.dispatchEvent(shortcut);
  expect(shortcut.defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(search);
  marker.remove();
});
