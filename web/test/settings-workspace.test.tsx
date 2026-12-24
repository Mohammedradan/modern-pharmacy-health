import { afterEach, it, expect, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { api, type Workspace } from '../src/dashboard';
import { buildGroups, filterGroups, matchingFieldKeys } from '../src/settings/workspace-nav';
import { sections } from '../src/settings/model';
import { available } from '../src/settings/model';
import Settings from '../src/settings/Settings';
import type { PlanState } from '../src/settings/model';

vi.mock('../src/dashboard', () => ({ api: { request: vi.fn() } }));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const workspace = {
  viewerId: 'owner',
  activeBranchId: 'branch',
  branches: [{ id: 'branch', name: 'الفرع الرئيسي' }],
  pages: [{ path: '/app/settings' }, { path: '/app/branches' }, { path: '/app/staff' }, { path: '/app/audit' }],
  permissions: ['settings.manage', 'storefront.manage', 'branches.manage', 'roles.read'],
} as unknown as Workspace;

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

const plan = {
  orderApprovalPolicy: 'manual_approval',
  partnerRoutingEnabled: true,
  partnerResponseWindowHours: 4,
  exchangeWindowHours: 24,
  reservationTtlHours: 24,
};

const state: PlanState = {
  plan,
  version: 3,
  approvedAt: '2026-12-20T09:00:00.000Z',
  approvedBy: 'owner',
  canApprove: true,
  history: [
    {
      version: 3,
      summary: 'مدة حجز المخزون: 24 ساعة',
      approvedAt: '2026-12-20T09:00:00.000Z',
      approvedBy: 'owner',
      approvedByName: 'مالك الصيدلية',
    },
  ],
  tracks: [
    {
      key: 'customer_order',
      title: 'طلب عميل بدون وصفة',
      audience: 'العميل والكاشير',
      note: 'أي سطر يتطلب وصفة يخرج من هذا المسار.',
      steps: [
        {
          title: 'موافقة الإدارة والقبول',
          status: 'under_review → accepted',
          role: 'مدير الفرع أو المالك',
          permission: 'orders.approve',
          decision: 'قبول أو رفض بسبب مكتوب',
          constraint: null,
        },
      ],
    },
    {
      key: 'prescription_order',
      title: 'طلب وصفة طبية',
      audience: 'الصيدلي',
      note: 'يُعرض على الصيدلي قبل التجهيز.',
      steps: [
        {
          title: 'اعتماد الصيدلي',
          status: 'pending → accepted',
          role: 'صيدلي',
          permission: 'prescriptions.approve',
          decision: 'اعتماد أو رفض',
          constraint: null,
        },
      ],
    },
  ],
  fixedRules: [{ key: 'fefo', label: 'حجز FEFO', detail: 'أقرب انتهاء صلاحية أولًا.' }],
  changes: [],
};

function route() {
  return vi.mocked(api.request).mockImplementation(async (path: string, opts?: { body?: unknown }) => {
    if (path === '/admin/orders-plan') return state;
    if (path === '/admin/orders-plan/preview')
      return { plan: (opts?.body as { plan: unknown }).plan, tracks: state.tracks, fixedRules: state.fixedRules, changes: [] };
    if (path === '/settings') return { settings, currencies: [{ code: 'YER', name: 'Yemen', scale: 2 }] };
    return {};
  });
}

it('groups the seven sections and three admin links in four ordered sets', () => {
  const tabs = available(workspace.permissions);
  const groups = buildGroups({
    tabs,
    pages: workspace.pages.map((p) => p.path),
    permissions: workspace.permissions,
    audit: false,
  });
  expect(groups.map((g) => g.title)).toEqual([
    'التأسيس والفرع',
    'الطلبات والمخزون',
    'العملاء والتسجيل',
    'الإدارة والرقابة',
  ]);
  expect(groups.map((g) => g.items.map((i) => i.name))).toEqual([
    ['هوية الصيدلية', 'متجر الفرع', 'وضع التشغيل'],
    ['خطة الطلبات', 'الطلبات والرسوم', 'تنبيهات المخزون'],
    ['تسجيل العملاء'],
    ['الفروع', 'الأدوار والصلاحيات', 'سجل الرقابة'],
  ]);
  for (const item of groups[3].items) {
    expect(item.external).toBe(true);
    expect(item.href).toBeTruthy();
  }
});

it('filters groups by section names, field labels and normalized Arabic without reordering', () => {
  const tabs = available(workspace.permissions);
  const groups = buildGroups({
    tabs,
    pages: workspace.pages.map((p) => p.path),
    permissions: workspace.permissions,
    audit: false,
  });
  const byField = filterGroups(groups, 'الضريبة');
  expect(byField.flatMap((g) => g.items.map((i) => i.name))).toEqual(['الطلبات والرسوم']);
  expect(filterGroups(groups, 'مهل').flatMap((g) => g.items.map((i) => i.name))).toContain('خطة الطلبات');
  expect(filterGroups(groups, 'غير موجود')).toEqual([]);
  const matched = matchingFieldKeys(sections[1].fields, 'الضريبة');
  expect([...matched]).toEqual(['taxRateBp']);
  expect(matchingFieldKeys(sections[1].fields, '').size).toBe(0);
});

it('renders search, external-link hints and switch inputs while keeping every form field mounted', async () => {
  route();
  const { container } = render(<Settings workspace={workspace} mode="settings" />);
  expect(await screen.findByText('الفرع النشط · الفرع الرئيسي')).toBeTruthy();
  expect(screen.getByRole('searchbox', { name: 'بحث سريع داخل الإعدادات' })).toBeTruthy();
  expect(screen.getAllByText('صفحة مستقلة')).toHaveLength(3);
  await screen.findByDisplayValue('Pharmacy');
  fireEvent.click(screen.getByRole('button', { name: /الطلبات والرسوم/ }));
  await screen.findByRole('switch', { name: /استقبال طلبات المتجر/ });
  const switchInput = container.querySelector<HTMLInputElement>('input[name="ordersEnabled"]');
  expect(switchInput?.getAttribute('role')).toBe('switch');
  expect(switchInput?.getAttribute('type')).toBe('checkbox');

  const search = screen.getByRole('searchbox', { name: 'بحث سريع داخل الإعدادات' });
  fireEvent.change(search, { target: { value: 'هوية' } });
  expect(screen.getByRole('button', { name: /هوية الصيدلية/ })).toBeTruthy();
  expect(screen.queryByRole('button', { name: /تنبيهات المخزون/ })).toBeNull();
  // Active form inputs stay mounted so FormData always contains every field.
  expect(container.querySelector('select[name="currencyCode"]')).toBeTruthy();
  expect(container.querySelector('input[name="ordersEnabled"]')).toBeTruthy();

  fireEvent.change(search, { target: { value: 'الضريبة' } });
  expect(container.querySelector('label.is-match input[name="taxRateBp"]')).toBeTruthy();
});

it('shows the sticky save bar only on dirty edits and removes it after discarding', async () => {
  route();
  const { container } = render(<Settings workspace={workspace} mode="settings" />);
  await screen.findByDisplayValue('Pharmacy');
  expect(container.querySelector('.pref-save-bar')).toBeNull();
  fireEvent.change(screen.getByDisplayValue('Pharmacy'), { target: { value: 'صيدلية جديدة' } });
  expect(container.querySelector('.pref-save-bar')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'تجاهل التعديلات' }));
  // confirmDiscard opens an in-app alertdialog; accept discarding the edits.
  const confirm = await screen.findByRole('alertdialog');
  fireEvent.click(confirm.querySelector<HTMLButtonElement>('.ui-button.negative')!);
  await waitFor(() => expect(container.querySelector('.pref-save-bar')).toBeNull());
});

it('uses segmented pills, collapsible tracks with all steps mounted, and toggle-all', async () => {
  route();
  const { container } = render(<Settings workspace={workspace} mode="settings" />);
  fireEvent.click(await screen.findByRole('button', { name: /خطة الطلبات/ }));
  await screen.findByText('النسخة المعتمدة #3');
  expect(container.querySelectorAll('.pref-segment-group')).toHaveLength(3);
  expect(screen.getAllByRole('radio', { name: '4 ساعة' })).toHaveLength(2);
  const details = [...container.querySelectorAll<HTMLDetailsElement>('details.plan-track')];
  expect(details).toHaveLength(2);
  expect(details[0]?.open).toBe(true);
  expect(details[1]?.open).toBe(false);
  // Every <ol class="plan-steps"> stays mounted even in closed tracks.
  expect(container.querySelectorAll('ol.plan-steps')).toHaveLength(2);
  expect(screen.getByText('اعتماد الصيدلي')).toBeTruthy();

  const toggle = screen.getByRole('button', { name: 'فتح الكل' });
  fireEvent.click(toggle);
  expect([...container.querySelectorAll<HTMLDetailsElement>('details.plan-track')].every((d) => d.open)).toBe(true);
  expect(screen.getByRole('button', { name: 'طي الكل' })).toBeTruthy();
});
