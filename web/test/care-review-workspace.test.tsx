import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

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
  history.replaceState(null, '', '/app/review');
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

it('renders branch-wide KPI cards from the queue summary and forwards filter picks', async () => {
  const setFilter = vi.fn();
  const boardState = { filter: 'all' };
  let emitCounts: ((counts: unknown) => void) | undefined;
  start.mockResolvedValue(undefined);
  createBoard.mockImplementation((options: { onCounts?: (counts: unknown) => void }) => {
    emitCounts = options.onCounts;
    return { start, destroy, setFilter, state: boardState };
  });

  render(<TreatmentReviewWorkspace staff={staff} />);
  await waitFor(() => expect(createBoard).toHaveBeenCalledOnce());
  emitCounts?.({ total: 5, new: 2, unread: 1, awaitingPatient: 1, needsInfo: 1, completed: 0 });

  const fresh = await screen.findByRole('button', { name: /طلبات جديدة/ });
  expect(fresh.textContent).toContain('2');
  expect(screen.getByRole('button', { name: /رسائل غير مقروءة/ }).textContent).toContain('1');
  expect(screen.getByRole('button', { name: /بانتظار موافقة المريض/ }).textContent).toContain('1');

  fireEvent.click(fresh);
  expect(setFilter).toHaveBeenCalledWith('new');
  expect(window.location.search).toContain('filter=new');
  expect(screen.getByText('طلبات جديدة', { selector: 'strong' })).toBeTruthy();

  const reset = screen.getByRole('button', { name: 'عرض الكل / إعادة تعيين المرشحات' });
  fireEvent.click(reset);
  expect(setFilter).toHaveBeenLastCalledWith('all');
  expect(window.location.search).not.toContain('filter=');
  expect(screen.queryByRole('button', { name: 'عرض الكل / إعادة تعيين المرشحات' })).toBeNull();
});

it('starts from the URL filter and keeps the status bar synchronized', async () => {
  history.replaceState(null, '', '/app/review?unread=true');
  const setFilter = vi.fn();
  start.mockResolvedValue(undefined);
  createBoard.mockReturnValue({ start, destroy, setFilter, state: { filter: 'unread' } });
  render(<TreatmentReviewWorkspace staff={staff} />);
  expect(await screen.findByText('رسائل غير مقروءة', { selector: 'strong' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'عرض الكل / إعادة تعيين المرشحات' })).toBeTruthy();
});

it('renders the five-step stepper in React and sends the patient reminder while quoted', async () => {
  const reloadDetail = vi.fn().mockResolvedValue(undefined);
  let emitDetail: ((request: unknown) => void) | undefined;
  let boardOptions: { hostStages?: boolean } | undefined;
  start.mockResolvedValue(undefined);
  request.mockResolvedValue({ status: 'quoted', remindedAt: '2026-06-01T10:00:00.000Z' });
  createBoard.mockImplementation((options: {
    onDetail?: (request: unknown) => void;
    hostStages?: boolean;
  }) => {
    emitDetail = options.onDetail;
    boardOptions = options;
    return { start, destroy, reloadDetail, state: { filter: 'all' } };
  });

  render(<TreatmentReviewWorkspace staff={staff} />);
  await waitFor(() => expect(createBoard).toHaveBeenCalledOnce());
  expect(boardOptions?.hostStages).toBe(true, 'the shell owns the stepper, the board must not draw a second one');
  expect(screen.queryByText('مراحل معالجة طلب العلاج')).toBeNull();

  await act(async () => {
    emitDetail?.({
      id: 'req-1', status: 'quoted', quotedAt: '2026-06-01T09:00:00.000Z',
      history: [{ eventType: 'review_started' }, { eventType: 'info_requested' }],
    });
  });

  for (const label of ['استلام الطلب', 'المراجعة والتسعير', 'التواصل والتوضيح', 'موافقة المريض', 'التجهيز والإغلاق']) {
    expect(screen.getByText(label)).toBeTruthy();
  }
  const current = document.querySelector('[data-stage="patient_approval"]');
  expect(current?.getAttribute('data-state')).toBe('current');
  expect(current?.getAttribute('aria-current')).toBe('step');
  expect(document.querySelector('[data-stage="communication"]')?.getAttribute('data-state')).toBe('done');
  expect(document.querySelectorAll('.tr-stage')).toHaveLength(5);

  const remind = screen.getByRole('button', { name: /إرسال تذكير للمريض/ });
  fireEvent.click(remind);
  await waitFor(() => expect(request).toHaveBeenCalledWith('/treatment-requests/req-1/remind', {
    method: 'POST', body: {}, expectedViewer: 'viewer-1', expectedBranch: 'branch-1',
  }));
  await waitFor(() => expect(reloadDetail).toHaveBeenCalledOnce());
  expect(await screen.findByText('تم إرسال تذكير للمريض بانتظار اعتماد التسعيرة.')).toBeTruthy();
});

it('marks the optional communication step current and hides the stepper without a selection', async () => {
  let emitDetail: ((request: unknown) => void) | undefined;
  start.mockResolvedValue(undefined);
  createBoard.mockImplementation((options: { onDetail?: (request: unknown) => void }) => {
    emitDetail = options.onDetail;
    return { start, destroy, state: { filter: 'all' } };
  });

  render(<TreatmentReviewWorkspace staff={staff} />);
  await waitFor(() => expect(createBoard).toHaveBeenCalledOnce());

  await act(async () => {
    emitDetail?.({ id: 'req-2', status: 'needs_info', history: [{ eventType: 'info_requested' }] });
  });
  expect(document.querySelector('[data-stage="communication"]')?.getAttribute('data-state')).toBe('current');
  expect(document.querySelector('[data-stage="review_pricing"]')?.getAttribute('data-state')).toBe('current');
  expect(screen.queryByRole('button', { name: /إرسال تذكير للمريض/ })).toBeNull();

  await act(async () => {
    emitDetail?.(null);
  });
  expect(screen.queryByText('مراحل معالجة طلب العلاج')).toBeNull();
});

it('lets the pharmacist print a treatment quote summary without internal pharmacist notes', async () => {
  const print = vi.spyOn(window, 'print').mockImplementation(() => {});
  let emitDetail: ((request: unknown) => void) | undefined;
  start.mockResolvedValue(undefined);
  createBoard.mockImplementation((options: { onDetail?: (request: unknown) => void }) => {
    emitDetail = options.onDetail;
    return { start, destroy, state: { filter: 'all' } };
  });

  render(<TreatmentReviewWorkspace staff={staff} />);
  await waitFor(() => expect(createBoard).toHaveBeenCalledOnce());

  await act(async () => {
    emitDetail?.({
      id: 'req-print',
      status: 'quoted',
      requestType: 'medicine_name',
      createdAt: '2026-06-01T09:00:00.000Z',
      customerName: 'سارة',
      medicineName: 'أيبوبروفين',
      patientNote: 'يفضّل شراب',
      pharmacistNotes: 'لا تُطبع هذه الملاحظة الداخلية',
      usageInstructions: 'ملعقة كل 8 ساعات',
      quotedTotalMinor: '2000',
      currencyCode: 'YER',
      items: [
        {
          name: 'أيبوبروفين شراب',
          quantityNumerator: '1',
          quantityDenominator: '1',
          lineTotalMinor: '2000',
          scale: 2,
          isAlternative: false,
          requiresPrescription: false,
        },
      ],
    });
  });

  fireEvent.click(await screen.findByRole('button', { name: 'طباعة ملخص التسعيرة' }));
  expect(print).toHaveBeenCalled();
  const sheet = document.body.querySelector('.print-root');
  expect(sheet?.textContent).toContain('ملخص تسعيرة علاج');
  expect(sheet?.textContent).toContain('سارة');
  expect(sheet?.textContent).toContain('يفضّل شراب');
  expect(sheet?.textContent).toContain('ملعقة كل 8 ساعات');
  expect(sheet?.textContent).not.toContain('لا تُطبع هذه الملاحظة الداخلية');
  expect(sheet?.textContent).not.toContain('رد الصيدلي');
  print.mockRestore();
});
