import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { Profile } from '../src/store/Customer';

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  logout: vi.fn(),
}));
vi.mock('../src/dashboard', () => ({
  api: { request: mocks.request, logout: mocks.logout },
}));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const customer = {
  viewerId: 'customer-self-1',
  id: 'customer-record-1',
  displayName: 'عميل تجريبي',
  canOrder: true,
};

it('shows only the authenticated customer saved addresses and directs shopping back to the catalog', async () => {
  mocks.request.mockResolvedValue({
    viewerId: customer.viewerId,
    addresses: [{
      id: 'address-1',
      label: 'المنزل',
      city: 'صنعاء',
      addressText: 'شارع الجامعة، جوار الصيدلية',
      contactName: 'عميل تجريبي',
      contactPhone: '+967700000000',
      deliveryNotes: null,
      isDefault: 1,
    }],
  });
  render(<Profile customer={customer} />);
  expect(await screen.findByText('المنزل')).toBeTruthy();
  expect(screen.getByText('صنعاء · شارع الجامعة، جوار الصيدلية')).toBeTruthy();
  expect(screen.getByText('العنوان الافتراضي')).toBeTruthy();
  const continueLink = screen.getByRole('link', { name: 'اختيار المنتجات ثم تحديد عنوان التوصيل' });
  expect(continueLink.getAttribute('href')).toBe('#shop');
  expect(mocks.request).toHaveBeenCalledOnce();
  expect(mocks.request).toHaveBeenCalledWith('/customer/addresses?workspace=1');
});

it('explains how to add an address when the customer has no saved addresses', async () => {
  mocks.request.mockResolvedValue({ viewerId: customer.viewerId, addresses: [] });
  render(<Profile customer={customer} />);
  expect(await screen.findByText(/لا توجد عناوين محفوظة بعد/)).toBeTruthy();
});

it('supports legacy saved addresses with no label', async () => {
  mocks.request.mockResolvedValue({
    viewerId: customer.viewerId,
    addresses: [{
      id: 'address-legacy',
      label: null,
      city: 'عدن',
      addressText: 'المنصورة',
      isDefault: 0,
    }],
  });
  render(<Profile customer={customer} />);
  expect(await screen.findByText('عنوان توصيل')).toBeTruthy();
  expect(screen.getByText('عدن · المنصورة')).toBeTruthy();
});
