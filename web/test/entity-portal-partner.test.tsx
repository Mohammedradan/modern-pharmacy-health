import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { EntityPortal, partnerInboundRowSchema } from '../src/management/EntityPortal';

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

const partnerUser = {
  id: 'partner-user-1',
  display_name: 'صيدلي شريك',
  phone: '+967770000001',
  email: null,
  roles: [],
  permissions: [],
  entity: {
    profileId: 'partner-1',
    categoryCode: 'partner_pharmacist',
    categoryName: 'صيدلي شريك',
    status: 'approved',
    businessName: 'صيدلية الشريك ب',
    landingRoute: '/entity-portal.html',
    enabledModules: ['profile', 'partner_inbound', 'partner_purchasing'],
    themeAccent: null,
    icon: 'building',
  },
};
const partnerProfile = {
  profileId: 'partner-1',
  businessName: 'صيدلية الشريك ب',
  categoryName: 'صيدلي شريك',
  status: 'approved',
  licenseNumber: 'LIC-P2',
  addressText: 'صنعاء',
  contactPhone: '+967770000001',
  enabledModules: ['profile', 'partner_inbound', 'partner_purchasing'],
  autoPublishOffers: false,
};
const inboxRows = [
  {
    id: 'in-1', sourceType: 'wholesale_exchange', sourceLabel: 'تبادل مع صيدلية شريكة',
    sourceRef: null, senderBusinessName: 'صيدلية الشريك أ', senderAreaText: 'الحي الأوسط',
    items: [{ name: 'باراسيتامول', sku: 'PCM-1', quantityNumerator: '2', quantityDenominator: '1', amountMinor: '3200' }],
    currencyCode: 'YER', status: 'pending', decisionReason: null, returnBadge: null,
    createdAt: '2026-12-23T10:00:00.000Z', expiresAt: '2026-12-24T10:00:00.000Z',
  },
  {
    id: 'in-2', sourceType: 'customer_order', sourceLabel: 'طلب عميل',
    sourceRef: 'ORD-000001', senderBusinessName: null,
    items: [{ name: 'أموكسيسيلين', sku: 'AMX-1', unitName: 'كبسولة', quantityNumerator: '1', quantityDenominator: '1' }],
    currencyCode: 'YER', status: 'pending', decisionReason: null, returnBadge: null,
    createdAt: '2026-12-23T10:00:00.000Z', expiresAt: '2026-12-23T14:00:00.000Z',
  },
  {
    id: 'in-3', sourceType: 'treatment_request', sourceLabel: 'طلب علاج',
    sourceRef: 'TR-1', senderBusinessName: null,
    items: [{ kind: 'medicine_name', name: 'باراسيتامول 500 ملغ' }],
    currencyCode: 'YER', status: 'pending', decisionReason: null, returnBadge: null,
    createdAt: '2026-12-23T10:00:00.000Z', expiresAt: '2026-12-23T14:00:00.000Z',
  },
];
const catalog = {
  items: [{ productId: 'p1', productUnitId: 'pu1', sku: 'PCM-1', name: 'باراسيتامول 500 ملغ',
    unitName: 'قرص', amountMinor: '3200', currencyCode: 'YER', barcode: '123456', requiresPrescription: false }],
};
const directory = { partners: [{ profileId: 'partner-a', businessName: 'صيدلية الشريك أ', areaText: 'الحي الأوسط' }] };
const activity = { purchases: [], exchanges: [] };

function mockPartner() {
  mocks.sessionUser.mockResolvedValue(partnerUser);
  mocks.request.mockImplementation(async (path: string) => {
    if (path === '/entity/profile') return { profile: partnerProfile };
    if (path.startsWith('/partner/inbox')) return { rows: inboxRows, counts: { pending: 3, accepted: 0, rejected: 0, expired: 0 } };
    if (path.startsWith('/partner/catalog')) return catalog;
    if (path === '/partner/directory') return directory;
    if (path.startsWith('/partner/purchases')) return activity;
    throw new Error('Unexpected request: ' + path);
  });
}

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
    this.dispatchEvent(new Event('close'));
  };
  mockPartner();
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it('parses all three unified inbox source types with strict labels', () => {
  for (const row of inboxRows) {
    expect(partnerInboundRowSchema.parse(row).sourceType).toBe(row.sourceType);
  }
  expect(() => partnerInboundRowSchema.parse({ ...inboxRows[0], sourceType: 'unknown' })).toThrow();
});

it('renders all three partner sections with unified source badges and no clinical data', async () => {
  render(<EntityPortal />);
  expect(await screen.findByRole('heading', { name: 'صندوق الطلبات الواردة' })).toBeTruthy();
  expect(screen.getByRole('heading', { name: 'دليل أسعار الجملة' })).toBeTruthy();
  expect(screen.getByRole('heading', { name: 'مشترياتي وطلبات التبادل' })).toBeTruthy();
  expect(document.querySelector('#entity-partner-inbound')).toBeTruthy();
  expect(document.querySelector('#entity-partner-catalog')).toBeTruthy();
  expect(document.querySelector('#entity-partner-purchasing')).toBeTruthy();
  expect((await screen.findAllByText('تبادل مع صيدلية شريكة')).length).toBeGreaterThan(0);
  expect(screen.getAllByText('طلب عميل').length).toBeGreaterThan(0);
  expect(screen.getAllByText('طلب علاج').length).toBeGreaterThan(0);
  expect(screen.getAllByText('باراسيتامول 500 ملغ').length).toBeGreaterThan(0);
  expect(screen.queryByText(/أعراض|حساسية|مرفقات/i)).toBeNull();
});

it('rejects a routed request with an 8-500 char reason through the guarded dialog', async () => {
  const actor = userEvent.setup();
  render(<EntityPortal />);
  await screen.findByText('صيدلية الشريك أ');
  const inbound = document.querySelector('#entity-partner-inbound')!;
  const articles = within(inbound as HTMLElement).getAllByRole('article');
  const customerOrderCard = articles.find((article) => article.textContent?.includes('ORD-000001'))!;
  await actor.click(within(customerOrderCard).getByRole('button', { name: 'رفض مع سبب' }));
  const dialog = screen.getByRole('dialog');
  await actor.type(within(dialog).getByRole('textbox', { name: /سبب الرفض/ }), 'قصير');
  await actor.click(within(dialog).getByRole('button', { name: 'تأكيد الرفض' }));
  expect(await within(dialog).findByText(/بين 8 و500 حرف/)).toBeTruthy();
  expect(mocks.request).not.toHaveBeenCalledWith(expect.stringContaining('/decision'), expect.anything());
  await actor.clear(within(dialog).getByRole('textbox', { name: /سبب الرفض/ }));
  await actor.type(within(dialog).getByRole('textbox', { name: /سبب الرفض/ }), 'الصنف غير متوفر لدينا هذا الأسبوع');
  await actor.click(within(dialog).getByRole('button', { name: 'تأكيد الرفض' }));
  await waitFor(() => {
    expect(mocks.request).toHaveBeenCalledWith('/partner/inbox/in-2/decision', expect.objectContaining({
      method: 'POST', body: { decision: 'reject', reason: 'الصنف غير متوفر لدينا هذا الأسبوع' },
    }));
  });
});

it('creates a wholesale purchase and an exchange request from the partner workspace', async () => {
  const actor = userEvent.setup();
  render(<EntityPortal />);
  await screen.findByRole('heading', { name: 'مشترياتي وطلبات التبادل' });
  const purchasing = document.querySelector('#entity-partner-purchasing') as HTMLElement;
  await actor.click(within(purchasing).getByRole('button', { name: 'طلب شراء بالجملة' }));
  const dialog = screen.getByRole('dialog');
  await actor.click(within(dialog).getByRole('checkbox'));
  await actor.click(within(dialog).getByRole('button', { name: 'إرسال الطلب' }));
  await waitFor(() => expect(mocks.request).toHaveBeenCalledWith('/partner/purchases',
    expect.objectContaining({ method: 'POST', body: { lines: [{ productUnitId: 'pu1', quantityNumerator: '1', quantityDenominator: '1' }] } })));

  await actor.click(within(purchasing).getByRole('button', { name: 'طلب تبادل مع شريك' }));
  const exchangeDialog = screen.getByRole('dialog');
  fireEvent.change(within(exchangeDialog).getByRole('combobox'), { target: { value: 'partner-a' } });
  await actor.click(within(exchangeDialog).getByRole('checkbox'));
  await actor.click(within(exchangeDialog).getByRole('button', { name: 'إرسال الطلب' }));
  await waitFor(() => expect(mocks.request).toHaveBeenCalledWith('/partner/exchanges',
    expect.objectContaining({ method: 'POST', body: expect.objectContaining({ targetProfileId: 'partner-a', currencyCode: 'YER' }) })));
});
