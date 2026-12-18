import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';\nimport type { ReactNode } from 'react';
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
  Modal: ({ title, children }: { title: string; children: ReactNode }) => (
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

  fireEvent.change(search, { target: { value: 'AMOX-500' } });
  search.setSelectionRange(0, search.value.length);
  const select = new KeyboardEvent('keydown', { key: 'F2', bubbles: true, cancelable: true });
  window.dispatchEvent(select);
  expect(select.defaultPrevented).toBe(true);
  expect(search.selectionStart).toBe(0);
  expect(search.selectionEnd).toBe('AMOX-500'.length);
});

it('leaves keyboard focus unchanged while the credit-customer chooser is open', async () => {
  render(
    <Counter
      ctx={{
        ...context,
        permissions: [
          ...context.permissions,
          'customer.account.read',
          'finance.invoice.read',
          'finance.invoice.issue',
        ],
      }}
      open={vi.fn()}
    />,
  );
  const search = await screen.findByRole('searchbox', { name: 'بحث عن صنف' });
  await screen.findByRole('button', { name: 'اختيار عميل للآجل' });
  const trigger = screen.getByRole('button', { name: 'اختيار عميل للآجل' });
  trigger.focus();
  fireEvent.click(trigger);
  expect(screen.getByRole('dialog', { name: 'حساب العميل' })).toBeTruthy();

  const shortcut = new KeyboardEvent('keydown', { key: 'F1', bubbles: true, cancelable: true });
  window.dispatchEvent(shortcut);
  expect(shortcut.defaultPrevented).toBe(false);
  expect(document.activeElement).toBe(trigger);
  expect(document.activeElement).not.toBe(search);
});
