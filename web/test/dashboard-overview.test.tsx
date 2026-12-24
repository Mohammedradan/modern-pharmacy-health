import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { Summary, Workspace } from '../src/dashboard';
import { attentionItems } from '../src/dashboard/attention';
import { DashboardOverview } from '../src/dashboard/DashboardOverview';

const request = vi.hoisted(() => vi.fn());
vi.mock('../src/dashboard', () => ({ api: { request } }));
import { NotificationCenter } from '../src/notifications/NotificationCenter';

const data: Summary = {
  branchId: 'branch-a',
  branchName: 'الفرع الأول',
  asOf: '2026-12-24T10:00:00.000Z',
  today: { orders: 11, salesTotalMinor: '815000', salesCount: 4, currencyCode: 'YER', minorUnitScale: 2 },
  orders: { underReview: 4 },
  pendingPrescriptions: 2,
  pendingTreatmentRequests: 3,
  openTickets: 5,
  activeCustomers: 6,
};
const allPages = [
  { path: '/app/orders', label: 'الطلبات', icon: 'orders' },
  { path: '/app/review', label: 'المراجعات', icon: 'chat' },
  { path: '/app/support', label: 'الدعم', icon: 'support' },
  { path: '/app/reports', label: 'التقارير', icon: 'reports' },
  { path: '/app/customers', label: 'العملاء', icon: 'customers' },
];
const workspace: Workspace = {
  viewerId: 'viewer',
  name: 'مدير الصيدلية',
  role: 'مالك',
  activeBranchId: 'branch-a',
  branches: [{ id: 'branch-a', code: 'A', name: 'الفرع الأول' }],
  permissions: [],
  pages: allPages,
  data,
  canAdjust: true,
  canAddProduct: false,
  canPrice: false,
  canPublish: false,
};

afterEach(() => {
  cleanup();
  request.mockReset();
});

describe('«ما يحتاج انتباهك الآن» attention strip', () => {
  it('shows all four permitted items with their real destinations and the unified treatment count', () => {
    const items = attentionItems(data, allPages);
    expect(items).toHaveLength(4);
    expect(items.map((item) => item.label)).toEqual([
      'طلبات تحت المراجعة',
      'وصفات بانتظار المراجعة',
      'طلبات علاج معلقة',
      'تذاكر الدعم المفتوحة',
    ]);
    expect(items.map((item) => item.path)).toEqual([
      '/app/orders?status=under_review',
      '/app/review#prescriptions',
      '/app/review#treatment',
      '/app/support',
    ]);
    expect(items.map((item) => item.count)).toEqual([4, 2, 3, 5]);
    expect(items.find((item) => item.key === 'treatment')?.description).toBe('تشمل الجديدة وبانتظار رد العميل');
    expect(new Set(items.map((item) => item.tone)).size).toBe(4);
  });

  it('emits no placeholder cards for limited roles or missing fields', () => {
    const limited = attentionItems(
      { branchId: 'branch-a', branchName: 'الفرع الأول', asOf: data.asOf, orders: { underReview: 1 }, openTickets: 2 },
      [{ path: '/app/orders', label: 'الطلبات', icon: 'orders' }, { path: '/app/support', label: 'الدعم', icon: 'support' }],
    );
    expect(limited.map((item) => item.key)).toEqual(['orders', 'tickets']);
    expect(attentionItems(data, [{ path: '/app/review', label: 'المراجعات', icon: 'chat' }]).map((item) => item.key))
      .toEqual(['prescriptions', 'treatment']);
    expect(attentionItems({ branchId: 'branch-a', branchName: 'الفرع الأول', asOf: data.asOf }, allPages)).toEqual([]);
  });

  it('renders the four pastel SVG badges and descriptive treatment note in the live overview', () => {
    const { container } = render(<DashboardOverview workspace={workspace} updated={false} refresh={() => {}} />);
    const strip = screen.getByRole('region', { name: 'ما يحتاج انتباهك الآن' });
    const links = [...strip.querySelectorAll('a.dashboard-attention-item')];
    expect(links).toHaveLength(4);
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      '/app/orders?status=under_review',
      '/app/review#prescriptions',
      '/app/review#treatment',
      '/app/support',
    ]);
    expect(strip.textContent).toContain('تشمل الجديدة وبانتظار رد العميل');
    expect(strip.querySelector('.dashboard-attention-count')?.textContent).toBe('4');
    const tones = [...container.querySelectorAll('.dashboard-tone-emerald, .dashboard-tone-success, .dashboard-tone-blue, .dashboard-tone-amber, .dashboard-tone-violet, .dashboard-tone-rose')]
      .map((node) => [...node.classList].find((name) => name.startsWith('dashboard-tone-')));
    expect(new Set(tones)).toEqual(new Set([
      'dashboard-tone-emerald', 'dashboard-tone-success', 'dashboard-tone-blue',
      'dashboard-tone-amber', 'dashboard-tone-violet', 'dashboard-tone-rose',
    ]));
    expect(container.querySelectorAll('svg use')).toBeTruthy();
    expect(strip.textContent).not.toMatch(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u);
  });

  it('uses the unified summary field for the notification bell without a second treatment poll', () => {
    request.mockResolvedValue({ requests: [], summary: { new: 0, awaitingPatient: 0 } });
    const bellWorkspace: Workspace = {
      ...workspace,
      permissions: ['treatment_requests.read'],
      pages: [{ path: '/app/review', label: 'المراجعات', icon: 'chat' }],
      data: { branchId: 'branch-a', branchName: 'الفرع الأول', asOf: data.asOf, pendingTreatmentRequests: 3 },
    };
    const { container } = render(<NotificationCenter workspace={bellWorkspace} enabled />);
    expect(container.querySelector('summary')?.getAttribute('aria-label')).toBe('عناصر تحتاج انتباهك، 3');
    expect(request).not.toHaveBeenCalledWith('/treatment-requests?limit=1', expect.anything());
  });
});
