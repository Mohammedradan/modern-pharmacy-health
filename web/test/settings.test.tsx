import { afterEach, it, expect, vi } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import {
  available,
  connect,
  display,
  parsePage,
  payload,
  readPatch,
  sections,
  storefront,
  type Page,
} from '../src/settings/model';
import { Diff } from '../src/settings/Audit';
import { api, type Workspace } from '../src/dashboard';
vi.mock('../src/dashboard', () => ({ api: { request: vi.fn() } }));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
const settings = {
  pharmacyName: 'Pharmacy',
  workingHours: '',
  addressText: '',
  contactPhone: '',
  currencyCode: 'YER',
  taxRateBp: 0,
  deliveryFeeMinor: 0,
  minimumOrderMinor: 0,
  ordersEnabled: true,
  orderApprovalPolicy: 'manual_approval',
  maintenanceMode: false,
  announcement: '',
  expiryAlertDays: 90,
  lowStockThreshold: 10,
};
const config = { settings, currencies: [{ code: 'YER', name: 'Yemen', scale: 2 }] };
const store = {
  isEnabled: true,
  allowPickup: true,
  allowDelivery: false,
  showDemoBanner: true,
  pharmacyDisplayName: 'Example',
  currencyCode: 'YER',
  pharmacyPhone: '',
  whatsappPhone: '',
  whatsappUrl: '',
};
const ctx = { viewerId: 'owner', activeBranchId: 'branch' } as Workspace;
function form(values: Record<string, string>) {
  const data = new FormData();
  for (const [k, v] of Object.entries(values)) data.set(k, v);
  return data;
}
it('separates institution settings from storefront and registration grants', () => {
  const general = available(['settings.manage']);
  expect(general.length).toBe(5);
  // The order plan owns the approval policy, so it is a tab of its own.
  expect(general.map((s) => s.scope)).toEqual(['global', 'plan', 'global', 'global', 'global']);
  expect(available(['settings.manage', 'storefront.manage']).some((s) => s.scope === 'registration')).toBe(
    false,
  );
  expect(available(['settings.manage', 'branches.manage']).some((s) => s.scope === 'store')).toBe(false);
});
it('parses Arabic integer units and submits only changed general fields with the original values', () => {
  const patch = readPatch(
    sections[1],
    settings,
    form({
      currencyCode: 'YER',
      taxRateBp: '٥٠٠',
      deliveryFeeMinor: '۲۵۰۵۰',
      minimumOrderMinor: '0',
      announcement: '  ',
      orderApprovalPolicy: 'manual_approval',
    }),
  );
  expect(patch).toEqual({ taxRateBp: 500, deliveryFeeMinor: 25050, ordersEnabled: false });
  expect(payload('global', settings, patch)).toEqual({ ...patch, expectedSettings: settings });
  expect(display('deliveryFeeMinor', { ...settings, ...patch }, config)).toContain('250.50');
  expect(display('taxRateBp', patch)).toContain('5٪');
});
it('does not coerce a missing threshold or round a fraction into an integer', () => {
  for (const v of ['', '٣٫١', '1e2', '-2', '366'])
    expect(() =>
      readPatch(sections[2], settings, form({ expiryAlertDays: v, lowStockThreshold: '10' })),
    ).toThrow();
  expect(readPatch(sections[2], settings, form({ expiryAlertDays: '٣٦٥', lowStockThreshold: '0' }))).toEqual({
    expiryAlertDays: 365,
    lowStockThreshold: 0,
  });
});
it('requires a fulfillment method and accepts only permitted contact links', () => {
  expect(storefront.safeParse({ ...store, allowPickup: false }).success).toBe(false);
  expect(storefront.safeParse({ ...store, whatsappUrl: 'https://example.test/' }).success).toBe(false);
  expect(storefront.safeParse({ ...store, whatsappUrl: 'https://wa.me/123' }).success).toBe(true);
});
it('preserves separate storefront and registration contracts', () => {
  expect(payload('store', store, { showDemoBanner: false })).toMatchObject({
    defaultCurrencyCode: 'YER',
    showDemoBanner: false,
    expectedSettings: store,
    pharmacyDisplayName: 'Example',
  });
  expect(payload('registration', { mode: 'manual_approval' }, { mode: 'disabled' })).toEqual({
    expectedMode: 'manual_approval',
    mode: 'disabled',
  });
});
const event: Page['events'][number] = {
  id: 'a',
  branchId: null,
  branchName: null,
  action: 'settings.updated',
  entityId: 'store.settings',
  entityType: 'app_settings',
  actorName: 'Example',
  actorUserId: 'u',
  occurredAt: '2026-12-13T00:00:00.000Z',
  before: settings,
  after: { ...settings, announcement: '<b>Example</b>' },
  reason: null,
};
it('keeps global events but rejects records from a different branch', () => {
  const page = { events: [event], nextCursor: null };
  expect(parsePage(page, 'branch').events).toHaveLength(1);
  expect(() => parsePage({ ...page, events: [{ ...event, branchId: 'other' }] }, 'branch')).toThrow();
});
it('shows only changed fields and renders stored text literally', () => {
  const { container } = render(<Diff event={event} />);
  expect(screen.getByText('<b>Example</b>')).toBeTruthy();
  expect(container.querySelector('b')).toBeNull();
  expect(screen.queryByText('اسم الصيدلية')).toBeNull();
});
it('pins audit paging to the viewer and branch with encoded filters', async () => {
  const request = vi.mocked(api.request).mockResolvedValue({ events: [], nextCursor: null });
  await connect(ctx).logs({ actor: 'A & B', action: '' }, 'stamp|id');
  expect(request).toHaveBeenCalledWith(
    '/admin/audit-logs?limit=25&actor=A+%26+B&after=stamp%7Cid',
    expect.objectContaining({ expectedViewer: 'owner', expectedBranch: 'branch', method: 'GET' }),
  );
});
it('keeps the policy out of the settings form while rendering its audit diff labels', () => {
  // The unified plan screen is the only writer; the settings document mirrors it.
  const orders = sections.find((s) => s.name === 'الطلبات والرسوم')!;
  expect(orders.fields.map((f) => f.key)).not.toContain('orderApprovalPolicy');
  const patch = payload(
    'orders',
    { ...settings },
    { ...settings, orderApprovalPolicy: 'auto_standard' },
  );
  expect(patch).toMatchObject({
    orderApprovalPolicy: 'auto_standard',
    expectedSettings: settings,
  });
  const policyEvent: Page['events'][number] = {
    ...event,
    before: settings,
    after: { ...settings, orderApprovalPolicy: 'auto_standard' },
  };
  render(<Diff event={policyEvent} />);
  expect(screen.getByText('سياسة قبول الطلبات')).toBeTruthy();
  expect(screen.getByText('auto_standard')).toBeTruthy();
});
