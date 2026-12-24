import { afterEach, it, expect, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { api, type Workspace } from '../src/dashboard';
import {
  available,
  connect,
  orderPlan,
  planEdits,
  planProblem,
  planState,
  readPatch,
  sections,
  type PlanState,
} from '../src/settings/model';
import { OrderPlanPanel } from '../src/settings/OrderPlan';
import Settings from '../src/settings/Settings';
import { hasUnsavedChanges } from '../src/ui/unsaved';
import { PlatformApiError } from '../../server/public/platform-api.js';

vi.mock('../src/dashboard', () => ({ api: { request: vi.fn() } }));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const ctx = {
  viewerId: 'owner',
  activeBranchId: 'branch',
  branches: [{ id: 'branch', name: 'الفرع الرئيسي' }],
  pages: [{ path: '/app/settings' }, { path: '/app/audit' }],
  permissions: ['settings.manage', 'orders_plan.manage'],
} as unknown as Workspace;

const plan = {
  orderApprovalPolicy: 'manual_approval',
  partnerRoutingEnabled: true,
  partnerResponseWindowHours: 4,
  exchangeWindowHours: 24,
  reservationTtlHours: 24,
};
const tracks = [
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
        constraint: 'القبول يحجز دفعات FEFO بمهلة 24 ساعة.',
      },
    ],
  },
];
const fixedRules = [
  { key: 'prescription_approval', label: 'اعتماد الوصفة الطبية', detail: 'لا يُعتمد إلا بصيدلي.' },
  { key: 'fefo_reservation', label: 'حجز FEFO', detail: 'أقرب انتهاء صلاحية أولًا.' },
];
const change = {
  key: 'orderApprovalPolicy',
  label: 'موافقة الإدارة على الطلبات العادية',
  before: 'manual_approval',
  beforeLabel: 'موافقة الإدارة على كل الطلبات',
  after: 'auto_standard',
  afterLabel: 'تلقائي للطلبات العادية',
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
    {
      version: 1,
      summary: 'الخطة الأساسية',
      approvedAt: null,
      approvedBy: null,
      approvedByName: 'الخطة الأساسية',
    },
  ],
  tracks,
  fixedRules,
  changes: [],
};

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

function route(overrides: { state?: PlanState; activation?: unknown } = {}) {
  return vi.mocked(api.request).mockImplementation(async (path: string, opts?: { body?: unknown }) => {
    if (path === '/admin/orders-plan') return overrides.state ?? state;
    if (path === '/admin/orders-plan/preview') {
      return { plan: (opts?.body as { plan: unknown }).plan, tracks, fixedRules, changes: [change] };
    }
    if (path === '/admin/orders-plan/activate') {
      if (overrides.activation) throw overrides.activation;
      const plan = (opts?.body as { plan: typeof state.plan }).plan;
      return {
        result: { version: 4, summary: change.afterLabel, changes: [change] },
        state: { ...state, plan, version: 4, canApprove: true },
      };
    }
    if (path === '/settings') return { settings, currencies: [{ code: 'YER', name: 'Yemen', scale: 2 }] };
    return {};
  });
}

it('shows the plan tab in place of a duplicated approval policy control', async () => {
  route();
  render(<Settings workspace={ctx} mode="settings" />);
  const tab = await screen.findByRole('button', { name: /خطة الطلبات/ });
  expect(available(['settings.manage']).map((s) => s.name)).toContain('خطة الطلبات');
  // The generic «الطلبات والرسوم» form no longer carries the policy field.
  const orders = sections.find((s) => s.name === 'الطلبات والرسوم')!;
  expect(orders.fields.map((f) => f.key)).not.toContain('orderApprovalPolicy');
  // A submitted policy is never part of a settings patch.
  const data = new FormData();
  for (const [key, value] of Object.entries({
    currencyCode: 'YER',
    taxRateBp: '0',
    deliveryFeeMinor: '0',
    minimumOrderMinor: '0',
    announcement: '',
    orderApprovalPolicy: 'auto_standard',
  }))
    data.set(key, value);
  const patch = readPatch(orders, settings, data);
  expect(patch).not.toHaveProperty('orderApprovalPolicy');

  fireEvent.click(tab);
  expect(await screen.findByText('النسخة المعتمدة #3')).toBeTruthy();
  expect(vi.mocked(api.request)).toHaveBeenCalledWith(
    '/admin/orders-plan',
    expect.objectContaining({ method: 'GET', expectedViewer: 'owner' }),
  );
});

it('previews the draft through the server and approves it with the expected version', async () => {
  route();
  const service = connect(ctx);
  render(<OrderPlanPanel service={service} />);
  await screen.findByText('النسخة المعتمدة #3');
  expect(screen.getByText('اعتماد الوصفة الطبية')).toBeTruthy();
  expect(screen.getByText('مدة حجز المخزون: 24 ساعة')).toBeTruthy();
  expect(screen.getByText('موافقة الإدارة والقبول')).toBeTruthy();

  fireEvent.click(screen.getByRole('radio', { name: /تلقائي للطلبات العادية/ }));
  await waitFor(() =>
    expect(vi.mocked(api.request)).toHaveBeenCalledWith(
      '/admin/orders-plan/preview',
      expect.objectContaining({
        method: 'POST',
        body: { plan: { ...plan, orderApprovalPolicy: 'auto_standard' } },
      }),
    ),
  );
  // The diff the owner sees is the server's, including the Arabic before/after labels.
  expect(await screen.findByText('ما سيتغير')).toBeTruthy();
  expect(screen.getAllByText('موافقة الإدارة على كل الطلبات').length).toBeGreaterThan(0);
  expect(hasUnsavedChanges()).toBe(true);

  fireEvent.click(screen.getByRole('button', { name: 'مراجعة واعتماد الخطة' }));
  const dialog = await screen.findByRole('dialog');
  expect(dialog.textContent).toContain('#4');
  expect(dialog.textContent).toContain('تلقائي للطلبات العادية');

  fireEvent.click(screen.getByRole('button', { name: 'اعتماد النسخة #4' }));
  await waitFor(() =>
    expect(vi.mocked(api.request)).toHaveBeenCalledWith(
      '/admin/orders-plan/activate',
      expect.objectContaining({
        method: 'POST',
        body: {
          plan: { ...plan, orderApprovalPolicy: 'auto_standard' },
          expectedVersion: 3,
          confirm: true,
        },
      }),
    ),
  );
  expect(await screen.findByText('النسخة المعتمدة #4')).toBeTruthy();
  expect(screen.getByText(/اعتُمدت الخطة كالنسخة 4/)).toBeTruthy();
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('keeps managers read-only and never offers them the approval action', async () => {
  route({ state: { ...state, canApprove: false } });
  render(<OrderPlanPanel service={connect(ctx)} />);
  await screen.findByText('النسخة المعتمدة #3');
  expect(screen.getByText(/الاعتماد مقصور على مالك الصيدلية/)).toBeTruthy();
  const auto = screen.getByRole('radio', { name: /تلقائي للطلبات العادية/ }) as HTMLInputElement;
  expect(Boolean(auto.closest('fieldset[disabled]'))).toBe(true);
  const approve = screen.getByRole('button', { name: 'مراجعة واعتماد الخطة' }) as HTMLButtonElement;
  expect(approve.disabled).toBe(true);
  fireEvent.click(approve);
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('keeps a stale plan from overwriting the newer approved version', async () => {
  route({
    activation: new PlatformApiError('changed', { status: 409, code: 'PLAN_CHANGED' }),
  });
  render(<OrderPlanPanel service={connect(ctx)} />);
  await screen.findByText('النسخة المعتمدة #3');
  fireEvent.click(screen.getByRole('radio', { name: /تلقائي للطلبات العادية/ }));
  await screen.findByText('ما سيتغير');
  fireEvent.click(screen.getByRole('button', { name: 'مراجعة واعتماد الخطة' }));
  fireEvent.click(await screen.findByRole('button', { name: 'اعتماد النسخة #4' }));
  expect((await screen.findAllByText(/اعتُمدت نسخة أحدث من الخطة/)).length).toBeGreaterThan(0);
  expect(screen.getByRole('dialog')).toBeTruthy();
});

it('never renders an epoch date (1970) when approvedAt is null', async () => {
  route();
  render(<OrderPlanPanel service={connect(ctx)} />);
  await screen.findByText('النسخة المعتمدة #3');
  const panel = document.body.textContent ?? '';
  // The seed version #1 (الخطة الأساسية) carries approvedAt: null — it must
  // never be formatted as 01/01/1970.
  expect(panel).not.toMatch(/1970|١٩٧٠/);
  expect(panel).toContain('غير معتمد يدويًا بعد');
  // Real approved versions (#2+) keep their actual timestamp.
  expect(panel).toMatch(/2026/);

  // The «آخر اعتماد» card also explains a missing top-level approval date.
  cleanup();
  route({ state: { ...state, approvedAt: null } });
  render(<OrderPlanPanel service={connect(ctx)} />);
  await screen.findByText('النسخة المعتمدة #3');
  const cleared = document.body.textContent ?? '';
  expect(cleared).not.toMatch(/1970|١٩٧٠/);
  expect(cleared).toContain('الافتراضي (قبل أول اعتماد)');

  // The production seed stores an epoch sentinel (NOT NULL column), not null.
  cleanup();
  route({ state: { ...state, approvedAt: '1970-01-01T00:00:00.000Z' } });
  render(<OrderPlanPanel service={connect(ctx)} />);
  await screen.findByText('النسخة المعتمدة #3');
  const seeded = document.body.textContent ?? '';
  expect(seeded).not.toMatch(/1970|١٩٧٠/);
  expect(seeded).toContain('الافتراضي (قبل أول اعتماد)');
});

it('validates the closed option lists and only sends the moved fields', () => {
  expect(orderPlan.safeParse({ ...plan, partnerResponseWindowHours: 5 }).success).toBe(false);
  expect(orderPlan.safeParse({ ...plan, exchangeWindowHours: 10 }).success).toBe(false);
  expect(orderPlan.safeParse({ ...plan, reservationTtlHours: 48 }).success).toBe(false);
  expect(orderPlan.safeParse({ ...plan, orderApprovalPolicy: 'always' }).success).toBe(false);
  expect(orderPlan.safeParse(plan).success).toBe(true);
  expect(planEdits(plan, { ...plan, reservationTtlHours: 1, partnerRoutingEnabled: false })).toEqual({
    partnerRoutingEnabled: false,
    reservationTtlHours: 1,
  });
  expect(planEdits(plan, plan)).toEqual({});
  expect(
    planProblem(new PlatformApiError('noop', { status: 409, code: 'PLAN_UNCHANGED' })),
  ).toMatch(/لا توجد تغييرات/);
  expect(planProblem(new PlatformApiError('forbidden', { status: 403, code: 'FORBIDDEN' }))).toMatch(
    /الاعتماد خطة الطلبات|صلاحية المالك/,
  );
  expect(planState.safeParse(state).success).toBe(true);
});
