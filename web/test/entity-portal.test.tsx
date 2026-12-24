import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { EntityPortal } from '../src/management/EntityPortal';

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  sessionUser: vi.fn(),
  logout: vi.fn(),
  changePassword: vi.fn(),
}));
vi.mock('../src/dashboard', () => ({
  api: { request: mocks.request },
  logout: mocks.logout,
  changePassword: mocks.changePassword,
  actionError: (error: unknown) => error instanceof Error ? error.message : 'تعذّر تنفيذ الإجراء.',
}));
vi.mock('../src/lib/session', () => ({
  authPath: (path: string) => path,
  sessionUser: mocks.sessionUser,
}));

const user = {
  id: 'entity-user-1',
  display_name: 'مدير الشركة',
  phone: '+967770000000',
  email: null,
  roles: [],
  permissions: [],
  entity: {
    profileId: 'profile-1',
    categoryCode: 'company',
    categoryName: 'شركة / مورد',
    status: 'approved',
    businessName: 'شركة الرعد للأدوية',
    landingRoute: '/entity-portal.html',
    enabledModules: ['profile', 'offers', 'stats'],
    themeAccent: null,
    icon: 'building',
  },
};
const profile = {
  profileId: 'profile-1',
  businessName: 'شركة الرعد للأدوية',
  categoryName: 'شركة / مورد',
  status: 'approved',
  licenseNumber: 'LIC-100',
  addressText: 'صنعاء',
  contactPhone: '+967770000000',
  enabledModules: ['profile', 'offers', 'stats'],
  autoPublishOffers: false,
  createdAt: '2026-12-01T08:00:00.000Z',
};
const offer = {
  offerId: 'offer-1',
  title: 'عرض السنة',
  description: 'الحق الفرصة واغتنم العرض',
  kind: 'offer',
  status: 'published',
  priceMinor: '125000',
  discountPercent: null,
  currencyCode: 'YER',
  minorUnitScale: 2,
  startsAt: '2026-12-01T08:00:00.000Z',
  endsAt: null,
};

function mockApprovedEntity() {
  mocks.sessionUser.mockResolvedValue(user);
  mocks.request.mockImplementation(async (path: string) => {
    if (path === '/entity/profile') return { profile };
    if (path === '/entity/offers?limit=100&workspace=1') {
      return { total: 1, byStatus: { draft: 0, pending_review: 0, published: 1, paused: 0, rejected: 0 }, offers: [offer] };
    }
    throw new Error('Unexpected request: ' + path);
  });
}

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
    this.dispatchEvent(new Event('close'));
  };
  mockApprovedEntity();
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it('explains the company workspace and displays profile and enabled modules', async () => {
  render(<EntityPortal />);
  expect(await screen.findByRole('heading', { name: 'شركة الرعد للأدوية' })).toBeTruthy();
  expect(screen.getByText('هذه بوابة إدارة شركتك، وليست حساب شراء مثل حساب العميل.')).toBeTruthy();
  expect(screen.getByRole('heading', { name: 'بيانات الشركة' })).toBeTruthy();
  expect(screen.getByText('رقم الترخيص / السجل')).toBeTruthy();
  expect(screen.getByText('LIC-100')).toBeTruthy();
  expect(screen.getByRole('heading', { name: 'العروض والخدمات' })).toBeTruthy();
  expect(screen.getByText(/إحصاءات العروض/)).toBeTruthy();
});

it('localizes offer status and explains what published means', async () => {
  render(<EntityPortal />);
  expect(await screen.findByText('عرض السنة')).toBeTruthy();
  expect(screen.getByText('منشور')).toBeTruthy();
  expect(screen.getByText(/حالة العرض منشور؛ يظهر للعملاء من تاريخ بدايته/)).toBeTruthy();
  expect(screen.queryByText('published')).toBeNull();
});

it('offers an obvious account menu and handles a failed server-backed logout', async () => {
  const actor = userEvent.setup();
  mocks.logout.mockRejectedValueOnce(new Error('انقطع الاتصال'));
  render(<EntityPortal />);
  await screen.findByText('عرض السنة');
  const header = screen.getByRole('banner');
  expect(within(header).getAllByRole('button', { name: 'حسابي' })).toHaveLength(1);
  expect(header.querySelector('.entity-header-logout')).toBeNull();
  expect(screen.queryByRole('button', { name: 'حسابي وتسجيل الخروج' })).toBeNull();
  await actor.click(within(header).getByRole('button', { name: 'حسابي' }));
  expect(screen.getByRole('dialog', { name: 'حساب الشركة' })).toBeTruthy();
  await actor.click(within(screen.getByRole('dialog', { name: 'حساب الشركة' })).getByRole('button', { name: 'تسجيل الخروج' }));
  expect(screen.getByText('هل تريد إنهاء جلسة حساب الشركة على هذا الجهاز؟')).toBeTruthy();
  await actor.click(screen.getByRole('button', { name: 'تأكيد تسجيل الخروج' }));
  expect(await screen.findByText('انقطع الاتصال')).toBeTruthy();
  expect(mocks.logout).toHaveBeenCalledOnce();
});

it('does not request or expose offers while the company is pending approval', async () => {
  mocks.request.mockReset();
  mocks.sessionUser.mockResolvedValue(user);
  mocks.request.mockResolvedValueOnce({
    profile: { ...profile, status: 'pending' },
  });
  render(<EntityPortal />);
  expect((await screen.findAllByText('بانتظار الاعتماد')).length).toBeGreaterThan(0);
  expect(screen.getByText(/طلب شركتك بانتظار اعتماد إدارة المنصة/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'إضافة عرض جديد' })).toBeNull();
  await waitFor(() => expect(mocks.request).toHaveBeenCalledOnce());
});

it('requests review after creating an offer when the category does not auto-publish', async () => {
  const actor = userEvent.setup();
  mocks.request.mockImplementation(async (path: string, options?: { method?: string }) => {
    if (path === '/entity/profile') return { profile };
    if (path === '/entity/offers?limit=100&workspace=1') {
      return { total: 0, byStatus: { draft: 0, pending_review: 0, published: 0, paused: 0, rejected: 0 }, offers: [] };
    }
    if (path === '/entity/offers' && options?.method === 'POST') return { offer: { ...offer, status: 'pending_review' } };
    throw new Error('Unexpected request: ' + path);
  });
  render(<EntityPortal />);
  await actor.click(await screen.findByRole('button', { name: 'إضافة عرض جديد' }));
  await actor.type(screen.getByLabelText('عنوان العرض'), 'عرض تجريبي');
  await actor.selectOptions(screen.getByLabelText('نوع المحتوى'), 'offer');
  fireEvent.change(screen.getByLabelText('تاريخ بداية العرض'), { target: { value: '2026-12-20T10:00' } });
  await actor.type(screen.getByLabelText(/السعر بوحدة العملة الصغرى · ر\.ي/), '25');
  await actor.click(screen.getByRole('button', { name: 'حفظ وإرسال العرض' }));
  expect(await screen.findByText(/تم إرسال العرض إلى إدارة المنصة للمراجعة/)).toBeTruthy();
  expect(mocks.request).toHaveBeenCalledWith('/entity/offers', expect.objectContaining({
    method: 'POST',
    body: expect.objectContaining({ title: 'عرض تجريبي', priceMinor: '25' }),
  }));
});

it('asks for confirmation before pausing or deleting an offer and aborts cleanly on cancel', async () => {
  const actor = userEvent.setup();
  const draftOffer = { ...offer, offerId: 'offer-2', title: 'مسودة عرض', status: 'draft' };
  mocks.request.mockImplementation(async (path: string, options?: { method?: string }) => {
    if (path === '/entity/profile') return { profile };
    if (path === '/entity/offers?limit=100&workspace=1') {
      return { total: 2, byStatus: { draft: 1, pending_review: 0, published: 1, paused: 0, rejected: 0 }, offers: [offer, draftOffer] };
    }
    if (path === '/entity/offers/offer-2' && options?.method === 'DELETE') return { deleted: true };
    throw new Error('Unexpected request: ' + path);
  });
  render(<EntityPortal />);
  await screen.findByText('عرض السنة');

  await actor.click(screen.getByRole('button', { name: 'إيقاف مؤقت' }));
  const pauseDialog = screen.getByRole('alertdialog', { name: 'إيقاف العرض مؤقتًا' });
  expect(within(pauseDialog).getByRole('button', { name: 'إلغاء' })).toBeTruthy();
  await actor.click(within(pauseDialog).getByRole('button', { name: 'إلغاء' }));
  expect(mocks.request.mock.calls.some((call) => call[1]?.method === 'PATCH')).toBe(false);

  await actor.click(screen.getByRole('button', { name: 'حذف المسودة' }));
  const deleteDialog = screen.getByRole('alertdialog', { name: 'حذف مسودة العرض' });
  await actor.click(within(deleteDialog).getByRole('button', { name: 'إلغاء' }));
  expect(mocks.request.mock.calls.some((call) => call[1]?.method === 'DELETE')).toBe(false);
});
