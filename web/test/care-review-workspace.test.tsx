import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';

const request = vi.hoisted(() => vi.fn());
const createBoard = vi.hoisted(() => vi.fn());
const destroy = vi.hoisted(() => vi.fn());
const start = vi.hoisted(() => vi.fn());

vi.mock('../src/dashboard', () => ({ api: { request } }));
vi.mock('../../server/public/treatment-review.js', () => ({
  createTreatmentReviewBoard: createBoard,
}));

import { TreatmentReviewWorkspace } from '../src/care/TreatmentReviewWorkspace';

afterEach(() => {
  cleanup();
  request.mockReset();
  createBoard.mockReset();
  destroy.mockReset();
  start.mockReset();
});

const staff = {
  name: 'صيدلي اختبار',
  role: 'صيدلي',
  viewerId: 'viewer-1',
  activeBranchId: 'branch-1',
  branches: [{ id: 'branch-1', name: 'فرع الاختبار', code: 'T1' }],
  pages: [],
  data: null,
  permissions: ['treatment_requests.read', 'treatment_requests.review'],
  canAdjust: false,
  canAddProduct: false,
  canPrice: false,
  canPublish: false,
};

it('pins every embedded review request to the current viewer and branch', async () => {
  start.mockResolvedValue(undefined);
  createBoard.mockImplementation(({ api: scoped }: { api: { request: (path: string, options?: object) => unknown } }) => ({
    start,
    destroy,
    scoped,
  }));

  render(<TreatmentReviewWorkspace staff={staff} />);
  await waitFor(() => expect(createBoard).toHaveBeenCalledOnce());

  const options = createBoard.mock.calls[0]?.[0] as {
    canReview: boolean;
    api: { request: (path: string, options?: object) => unknown };
  };
  expect(options.canReview).toBe(true);
  expect(options.api.request).toBeTypeOf('function');

  options.api.request('/treatment-requests', { method: 'GET' });
  expect(request).toHaveBeenCalledWith('/treatment-requests', {
    method: 'GET',
    expectedViewer: 'viewer-1',
    expectedBranch: 'branch-1',
  });
  expect(screen.getByText(/أعداد شرائح التصفية تخص النتائج المحمّلة/)).toBeTruthy();
  expect(screen.getByText('فرع الاختبار')).toBeTruthy();
});

it('destroys the embedded pollers when the review workspace unmounts', async () => {
  start.mockResolvedValue(undefined);
  createBoard.mockReturnValue({ start, destroy });

  const ui = render(<TreatmentReviewWorkspace staff={staff} />);
  await waitFor(() => expect(start).toHaveBeenCalledOnce());
  ui.unmount();
  expect(destroy).toHaveBeenCalledOnce();
});
