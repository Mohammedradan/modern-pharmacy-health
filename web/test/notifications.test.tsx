import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, act, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Workspace } from '../src/dashboard';
const request = vi.hoisted(() => vi.fn());
vi.mock('../src/dashboard', () => ({ api: { request } }));
import { NotificationCenter } from '../src/notifications/NotificationCenter';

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
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  request.mockReset();
});

it('shows branch-scoped unread treatment messages and links to the unread queue', async () => {
  request.mockResolvedValue({
    requests: [{
      id: 'request-1',
      branchId: 'branch-a',
      requestType: 'medicine_name',
      status: 'under_review',
      customerName: 'عميل تجريبي',
      medicineName: 'دواء تجريبي',
      createdAt: '2026-12-17T09:00:00.000Z',
      unreadStaffMessages: 2,
    }],
    summary: { new: 0, awaitingPatient: 0 },
  });
  const user = userEvent.setup();
  const ui = render(<NotificationCenter workspace={workspace} enabled />);
  await waitFor(() => expect(request).toHaveBeenCalled());
  await user.click(ui.container.querySelector('summary')!);
  await screen.findByText('عميل تجريبي');
  expect(screen.getByText('2')).toBeTruthy();
  const link = screen.getByRole('link', { name: /عرض الكل/ });
  expect(link.getAttribute('href')).toBe('/app/review?unread=true#treatment');
  expect(request).toHaveBeenCalledWith('/treatment-requests?unread=true&limit=100', { expectedViewer: 'viewer', expectedBranch: 'branch-a' });
});

it('rejects results from a different branch and preserves the empty state', async () => {
  request.mockResolvedValue({
    requests: [{
      id: 'request-1',
      branchId: 'branch-b',
      requestType: 'medicine_name',
      status: 'under_review',
      customerName: 'بيانات فرع آخر',
      medicineName: null,
      createdAt: '2026-12-17T09:00:00.000Z',
      unreadStaffMessages: 1,
    }],
    summary: { new: 0, awaitingPatient: 0 },
  });
  const user = userEvent.setup();
  const ui = render(<NotificationCenter workspace={workspace} enabled />);
  await user.click(ui.container.querySelector('summary')!);
  await screen.findByRole('alert');
  expect(screen.queryByText('بيانات فرع آخر')).toBeNull();
});

it('polls new orders and pending prescriptions for staff with access', async () => {
  const opsWorkspace: Workspace = {
    ...workspace,
    permissions: ['orders.read', 'treatment_requests.read'],
    pages: [
      { path: '/app/orders', label: 'الطلبات', icon: 'orders' },
      { path: '/app/review', label: 'المراجعات', icon: 'prescription' },
    ],
  };
  request.mockImplementation(async (path: string) => {
    if (path.startsWith('/orders'))
      return { branchId: 'branch-a', pageSize: 12, rows: [], total: 0, counts: { under_review: 3 }, review: true, dispatch: true };
    if (path.startsWith('/treatment-requests'))
      return { requests: [], summary: { new: 2, awaitingPatient: 1 } };
    return { requests: [] };
  });
  const user = userEvent.setup();
  const ui = render(<NotificationCenter workspace={opsWorkspace} enabled />);
  await waitFor(() => expect(request).toHaveBeenCalled());
  await user.click(ui.container.querySelector('summary')!);
  const ordersLink = await screen.findByRole('link', { name: /طلبات جديدة بانتظار المراجعة/ });
  expect(ordersLink.getAttribute('href')).toBe('/app/orders?status=under_review');
  expect(screen.getByRole('link', { name: /طلبات العلاج المعلقة/ }).getAttribute('href')).toBe('/app/review#treatment');
  expect(screen.getAllByText('3 طلبات')).toHaveLength(2);
});

it('does not poll while hidden and refreshes immediately when visible again', async () => {
  vi.useFakeTimers();
  request.mockResolvedValue({ requests: [], summary: { new: 0, awaitingPatient: 0 } });
  const hidden = vi.spyOn(document, 'hidden', 'get');
  hidden.mockReturnValue(false);
  render(<NotificationCenter workspace={workspace} enabled />);
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(request).toHaveBeenCalled();
  request.mockClear();
  hidden.mockReturnValue(true);
  document.dispatchEvent(new Event('visibilitychange'));
  await act(async () => { await vi.advanceTimersByTimeAsync(60000); });
  expect(request).not.toHaveBeenCalled();
  hidden.mockReturnValue(false);
  document.dispatchEvent(new Event('visibilitychange'));
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(request).toHaveBeenCalled();
});
