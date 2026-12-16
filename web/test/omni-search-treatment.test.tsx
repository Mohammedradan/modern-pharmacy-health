import { afterEach, expect, it, vi } from 'vitest';
import type { Workspace } from '../src/dashboard';
const mocks = vi.hoisted(() => ({ request: vi.fn(), queue: vi.fn(), customers: vi.fn() }));
vi.mock('../src/dashboard', () => ({ api: { request: mocks.request } }));
vi.mock('../src/dispatch/model', () => ({ readQueue: mocks.queue }));
vi.mock('../src/directory/model', () => ({ customerList: mocks.customers }));
import { searchRecords } from '../src/search/OmniSearch';

afterEach(() => vi.clearAllMocks());

const workspace: Workspace = {
  viewerId: 'viewer',
  name: 'موظف',
  role: 'صيدلي',
  activeBranchId: 'branch-a',
  branches: [{ id: 'branch-a', code: 'A', name: 'الفرع الأول' }],
  permissions: ['treatment_requests.read'],
  canAdjust: false,
  canAddProduct: false,
  canPrice: false,
  canPublish: false,
  data: null,
  pages: [{ path: '/app/review', label: 'المراجعات', icon: 'chat' }],
};

it('searches branch-scoped treatment requests and opens the selected request directly', async () => {
  mocks.request.mockResolvedValue({
    requests: [{
      id: 'treatment-1',
      branchId: 'branch-a',
      requestType: 'medicine_name',
      customerName: 'عميل البحث',
      medicineName: 'دواء تجريبي',
      createdAt: '2026-12-17T09:00:00.000Z',
    }],
  });
  const result = await searchRecords('دواء', workspace);
  expect(result.items).toEqual([{
    path: '/app/review?request=treatment-1#treatment',
    title: 'عميل البحث',
    detail: 'طلب علاج · طلب دواء',
    icon: 'chat',
  }]);
  expect(mocks.request).toHaveBeenCalledWith('/treatment-requests?search=%D8%AF%D9%88%D8%A7%D8%A1&limit=5', { expectedViewer: 'viewer', expectedBranch: 'branch-a' });
});

it('rejects treatment search rows from a different active branch', async () => {
  mocks.request.mockResolvedValue({
    requests: [{
      id: 'treatment-1',
      branchId: 'branch-b',
      requestType: 'medicine_name',
      customerName: 'بيانات فرع آخر',
      medicineName: 'دواء',
      createdAt: '2026-12-17T09:00:00.000Z',
    }],
  });
  const result = await searchRecords('دواء', workspace);
  expect(result.items).toEqual([]);
  expect(result.incomplete).toBe(true);
});
