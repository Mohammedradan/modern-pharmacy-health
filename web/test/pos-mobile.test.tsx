/**
 * The cashier's phone layout (390px) must keep the customer chooser reachable.
 * jsdom has no layout engine, so the markup behaviour is exercised here and the
 * responsive rules that expose the control are asserted from pos.css.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Counter } from '../src/pos/Counter';

const request = vi.hoisted(() => vi.fn());
vi.mock('../src/dashboard', () => ({ api: { request }, login: vi.fn() }));
afterEach(() => {
  cleanup();
  localStorage.clear();
  request.mockReset();
  vi.unstubAllGlobals();
});

const ctx = {
  viewerId: 'u',
  branch: 'b',
  name: 'الفرع',
  permissions: [
    'sales.sale.create',
    'catalog.product.read',
    'customer.account.read',
    'finance.invoice.read',
    'finance.invoice.issue',
  ],
};
const customer = {
  id: 'c1',
  name: 'أحمد علي',
  currency: 'YER',
  scale: 2,
  available: '450000',
  lastFour: '0123',
};

function phone(width = 390) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 });
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: /max-width:\s*740px/.test(query) && width <= 740,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }));
}

it('opens the customer chooser and attaches an account on a 390px phone', async () => {
  phone(390);
  request.mockImplementation((path: string) => {
    if (path.startsWith('/catalog/products?')) return Promise.resolve({ branchId: 'b', products: [] });
    if (path.startsWith('/sales/credit-customers'))
      return Promise.resolve({ branchId: 'b', customers: [customer] });
    return Promise.reject(new Error('unexpected ' + path));
  });
  const user = userEvent.setup();
  render(<Counter ctx={ctx} open={vi.fn()} />);
  await user.click(await screen.findByRole('button', { name: 'اختيار العميل' }));
  const chooser = await screen.findByRole('dialog', { name: 'حساب العميل' });
  // The chooser uses the one shared dialog shell.
  expect(chooser.classList.contains('ui-dialog')).toBe(true);
  await user.type(within(chooser).getByLabelText('اسم العميل'), 'أحمد');
  await user.click(await within(chooser).findByRole('button', { name: /أحمد علي/ }));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'حساب العميل' })).toBeNull());
  expect(screen.getByRole('button', { name: 'العميل: أحمد علي' })).toBeTruthy();
  expect(screen.getByText(/المتاح للآجل/).textContent).toContain('4,500.00');
});

it('keeps the phone catalogue control visible and the dialog inside the viewport', () => {
  const cwd = process.cwd();
  const webRoot = existsSync(join(cwd, 'src', 'style.css')) ? cwd : resolve(cwd, 'web');
  const css = readFileSync(join(webRoot, 'src', 'pos', 'pos.css'), 'utf8');
  const phoneRules = css.slice(css.indexOf('@media (max-width: 740px)'));
  // The catalogue-view chooser button is one of the .till-mobile controls.
  expect(css).toMatch(/\.till \.till-mobile,[^{]*\{[^}]*display:\s*none/);
  expect(phoneRules).toMatch(/\.till \.till-mobile\s*\{[^}]*display:\s*flex/);
  // The catalogue column is the visible one in the catalogue view on a phone.
  expect(phoneRules).toMatch(/\.till-catalog-view \.checkout-layout > section:last-child\s*\{[^}]*display:\s*none/);
  // The dialog shell narrows to the viewport instead of overflowing it.
  expect(readFileSync(join(webRoot, 'src', 'ui', 'components.css'), 'utf8')).toMatch(
    /@media \(max-width: 740px\)[\s\S]*\.ui-dialog\.ui-dialog\.ui-dialog\s*\{[^}]*width:\s*calc\(100vw - 20px\)/,
  );
});
