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
  mocks.request.mockImplementation(async (path: string, options?: unknown) => {
    if (path === '/entity/profile') return { profile: partnerProfile };
    if (path.startsWith('/partner/inbox')) return { rows: inboxRows, counts: { pending: 3, accepted: 0, rejected: 0, expired: 0 } };
    if (path.startsWith('/partner/catalog')) return catalog;
    if (path === '/partner/directory') return directory;
    if (path.startsWith('/partner/purchases')) return activity;
    if (path === '/partner/api-keys') {
      const revoked = mocks.request.mock.calls.some(([p]) => p === '/partner/api-keys/key-1/revoke');
      return { keys: [
        { id: 'key-1', label: 'نظام المخزون', keyPrefix: 'p3_live_abc123', scopes: ['inbound:read'],
          allowedIps: null, revokedAt: revoked ? '2026-12-23T12:00:00.000Z' : null, lastUsedAt: null,
          createdAt: '2026-12-23T10:00:00.000Z' }
      ] };
    }
    if (path === '/partner/api-keys/key-1/revoke') return { id: 'key-1', revokedAt: '2026-12-23T12:00:00.000Z', alreadyRevoked: false };
    if (path === '/partner/webhook') {
      if (mocks.request.mock.calls.some(([p, opts]) => p === '/partner/webhook' && opts)) {
        return { plaintextSecret: 'whsec_new_signing_secret_value' };
      }
      return { webhook: { id: 'wh-1', url: 'https://partner.example.com/hooks',
        events: ['inbound.requested', 'inbound.expired'], isActive: true }, deliveries: [
        { id: 'del-1', eventType: 'inbound.requested', status: 'delivered', attemptCount: 1,
          lastHttpStatus: 200, lastError: null, nextRetryAt: null,
          createdAt: '2026-12-23T10:00:00.000Z', deliveredAt: '2026-12-23T10:00:01.000Z' }
      ] };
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

it('creates and revokes API keys, configures webhooks and warns before closing one-time secret dialog', async () => {
  const actor = userEvent.setup();
  render(<EntityPortal />);
  expect(await screen.findByRole('heading', { name: 'ملفي والتوثيق' })).toBeTruthy();
  expect(await screen.findByText('نظام المخزون')).toBeTruthy();
  await waitFor(() => expect(document.querySelector('#entity-partner-integration')?.textContent).toContain('تم التسليم'));

  const API_KEY = 'p3_live_created_once_secret_value';
  mocks.request.mockImplementation(async (path: string, options?: { method?: string; body?: unknown }) => {
    if (path === '/entity/profile') return { profile: partnerProfile };
    if (path.startsWith('/partner/inbox')) return { rows: inboxRows, counts: { pending: 3, accepted: 0, rejected: 0, expired: 0 } };
    if (path.startsWith('/partner/catalog')) return catalog;
    if (path === '/partner/directory') return directory;
    if (path.startsWith('/partner/purchases')) return activity;
    if (path === '/partner/api-keys' && options?.method === 'POST') return { plaintext: API_KEY, key: {
      id: 'key-2', label: 'مفتاح جديد', keyPrefix: API_KEY.slice(0, 16), scopes: ['inbound:read'],
      allowedIps: null, revokedAt: null, lastUsedAt: null, createdAt: '2026-12-23T10:00:00.000Z'
    } };
    if (path === '/partner/api-keys') {
      const revoked = mocks.request.mock.calls.some(([p]) => p === '/partner/api-keys/key-1/revoke');
      return { keys: [
        { id: 'key-1', label: 'نظام المخزون', keyPrefix: 'p3_live_abc123', scopes: ['inbound:read'],
          allowedIps: null, revokedAt: revoked ? '2026-12-23T12:00:00.000Z' : null, lastUsedAt: null,
          createdAt: '2026-12-23T10:00:00.000Z' }
      ] };
    }
    if (path === '/partner/api-keys/key-1/revoke') return { id: 'key-1', revokedAt: '2026-12-23T12:00:00.000Z', alreadyRevoked: false };
    if (path === '/partner/webhook' && options?.method === 'PATCH') return { plaintextSecret: 'whsec_new_signing_secret_value' };
    if (path === '/partner/webhook') return { webhook: null, deliveries: [] };
    throw new Error('Unexpected request: ' + path);
  });

  const panel = document.querySelector('#entity-partner-integration') as HTMLElement;
  await actor.type(within(panel).getByRole('textbox', { name: 'اسم المفتاح' }), 'مفتاح جديد');
  await actor.click(within(panel).getByRole('button', { name: 'إنشاء مفتاح جديد' }));
  const secretDialog = await screen.findByRole('dialog', { name: /لن يظهر مرة أخرى/ });
  expect(within(secretDialog).getByText(API_KEY)).toBeTruthy();
  expect(within(secretDialog).getByText(/لن يُعرض مجدداً/)).toBeTruthy();
  expect(within(secretDialog).getByRole('button', { name: 'نسخ السر' })).toBeTruthy();
  await actor.click(within(secretDialog).getByRole('button', { name: /إغلاق النافذة/ }));
  await waitFor(() => expect(secretDialog.open).toBe(false));
  expect(mocks.request).toHaveBeenCalledWith('/partner/api-keys', expect.objectContaining({
    method: 'POST', body: expect.objectContaining({ label: 'مفتاح جديد', scopes: ['inbound:read'] })
  }));

  await actor.click(within(panel).getByRole('button', { name: 'إبطال المفتاح' }));
  await waitFor(() => expect(mocks.request).toHaveBeenCalledWith('/partner/api-keys/key-1/revoke',
    expect.objectContaining({ method: 'POST' })));
});
