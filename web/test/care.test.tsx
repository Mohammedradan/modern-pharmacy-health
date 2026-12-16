import { afterEach, it, expect, vi } from 'vitest';
import { render, screen, cleanup, waitFor, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { client, valid, retryKey, treatment, prescription } from '../src/care/model';
import { Preview, Intake } from '../src/care/Forms';
import { Detail } from '../src/care/Detail';
import { PatientMenu } from '../src/care/PatientMenu';
import { queueUrl } from '../src/care/Care';
const logoutMock = vi.hoisted(() => vi.fn());
import { api } from '../src/dashboard';
vi.mock('../src/dashboard', () => ({ api: { request: vi.fn() }, logout: logoutMock }));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
  logoutMock.mockReset();
  vi.unstubAllGlobals();
});
const file = new File(['test'], 'sample.png', { type: 'image/png' });

it('provides patient navigation and a confirmed logout action from the care menu', async () => {
  const user = userEvent.setup();
  render(<PatientMenu name="حساب عميل تجريبي" />);
  const dialog = document.querySelector('dialog') as HTMLDialogElement;
  dialog.showModal = () => { dialog.open = true; };
  dialog.close = () => {
    dialog.open = false;
    dialog.dispatchEvent(new Event('close'));
  };

  await user.click(screen.getByRole('button', { name: 'القائمة' }));
  expect(dialog.open).toBe(true);
  expect(screen.getByText('حساب عميل تجريبي')).toBeTruthy();
  expect(screen.getByRole('link', { name: /العودة إلى المتجر/ }).getAttribute('href')).toBe('/app/store');
  expect(screen.getByRole('link', { name: /العلاج والاستشارات/ }).getAttribute('href')).toBe('/app/care#treatment');

  await user.click(screen.getByRole('button', { name: 'تسجيل الخروج' }));
  expect(screen.getByText('هل تريد تسجيل الخروج من هذا الجهاز؟')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'إلغاء' }));
  expect(logoutMock).not.toHaveBeenCalled();

  await user.click(screen.getByRole('button', { name: 'تسجيل الخروج' }));
  logoutMock.mockRejectedValueOnce(new Error('offline'));
  await user.click(screen.getByRole('button', { name: 'تأكيد تسجيل الخروج' }));
  await screen.findByRole('alert');
  expect(logoutMock).toHaveBeenCalledOnce();
  expect(dialog.open).toBe(true);
});
it('allows PDF only in treatment and enforces the 5 MiB boundary before sending', () => {
  const pdf = new File(['test'], 'a.pdf', { type: 'application/pdf' });
  expect(valid(pdf, true)).toBe(false);
  expect(valid(pdf, false)).toBe(true);
  expect(valid(file, true)).toBe(true);
  expect(valid({ ...file, size: 5242881, type: file.type } as File, false)).toBe(false);
  expect(valid(new File([], 'empty.png', { type: file.type }), true)).toBe(false);
});
it('keeps retries per file and linked order without storing a medical draft', () => {
  const key = retryKey(),
    first = key('a', file);
  expect(key('a', file)).toBe(first);
  expect(key('a', new File(['test'], 'sample.png'))).not.toBe(first);
  expect(key('b', file)).not.toBe(first);
});
it('releases local images on replacement and dismissal', () => {
  const revokeObjectURL = vi.fn();
  vi.stubGlobal('URL', { createObjectURL: () => 'blob:demo', revokeObjectURL });
  const ui = render(<Preview file={file} />);
  ui.rerender(<Preview file={new Blob()} />);
  ui.unmount();
  expect(revokeObjectURL).toHaveBeenCalledTimes(2);
});
it('pins authenticated reads and writes to the rendered context', async () => {
  const send = vi.mocked(api.request).mockResolvedValue({});
  await client('viewer', 'active')('/prescriptions', {});
  expect(send).toHaveBeenCalledWith(
    '/prescriptions',
    expect.objectContaining({ expectedViewer: 'viewer', expectedBranch: 'active', method: 'POST' }),
  );
});
const rx = prescription.parse({
  id: 'r',
  branchId: 'b',
  status: 'in_review',
  submittedAt: '2026-12-01',
  orderId: null,
});
it('does not display a decision form to a read-only reviewer', () => {
  render(<Detail item={rx} staff can={false} path="/r" call={vi.fn()} done={vi.fn()} />);
  expect(screen.queryByRole('combobox')).toBeNull();
  expect(screen.getByText(/لصيدلي مخوّل/)).toBeTruthy();
});
it('requires a choice and submits null for an empty approval note', async () => {
  const user = userEvent.setup(),
    call = vi.fn();
  render(<Detail item={rx} staff can path="/r" call={call} done={vi.fn()} />);
  const button = screen.getByText('تسجيل القرار النهائي');
  await user.click(button);
  expect(call).not.toHaveBeenCalled();
  await user.selectOptions(screen.getByRole('combobox'), 'approved');
  await user.click(button);
  expect(call).toHaveBeenCalledWith('/r/review/decision', { decision: 'approved', note: null });
});
it('changes intake type without sending obsolete medicine fields', async () => {
  const user = userEvent.setup(),
    call = vi.fn().mockResolvedValue({ request: { id: 'x' } }),
    done = vi.fn();
  render(<Intake rx={false} path="/new" call={call} orders={[]} done={done} />);
  await user.type(screen.getByLabelText('اسم الدواء'), 'example');
  await user.selectOptions(screen.getByRole('combobox'), 'symptom_consultation');
  await user.type(screen.getByLabelText('وصف الأعراض'), 'training');
  await user.click(screen.getByText('إرسال الطلب للصيدلية'));
  await waitFor(() => expect(done).toHaveBeenCalledWith('x'));
  expect(call.mock.calls[0][1]).not.toHaveProperty('medicineName');
});
it('shows the precise quote without linking customers to a legacy screen', async () => {
  const item = treatment.parse({
    ...rx,
    createdAt: rx.submittedAt,
    requestType: 'medicine_name',
    status: 'quoted',
    quoteVersion: 1,
    currencyCode: 'YER',
    quotedTotalMinor: '9007199254740993',
    items: [
      {
        name: 'example',
        scale: 2,
        quantityNumerator: '1',
        quantityDenominator: '2',
        lineTotalMinor: '9007199254740993',
        requiresPrescription: false,
        isAlternative: true,
      },
    ],
  });
  render(
    <Detail
      item={item}
      staff={false}
      can
      path="/r"
      call={vi.fn().mockResolvedValue({ messages: [] })}
      done={vi.fn()}
    />,
  );
  await screen.findByText('إرسال الرسالة');
  expect(screen.getByText('90,071,992,547,409.93 ر.ي')).toBeTruthy();
  expect(screen.queryByRole('link')).toBeNull();
});
it('polls new conversation messages every 10 seconds and pauses while the page is hidden', async () => {
  vi.useFakeTimers();
  const item = treatment.parse({
    ...rx,
    createdAt: rx.submittedAt,
    requestType: 'medicine_name',
    status: 'under_review',
    quoteVersion: 0,
  });
  const call = vi.fn()
    .mockResolvedValueOnce({ messages: [] })
    .mockResolvedValueOnce({
      messages: [{ id: 'm1', senderRole: 'pharmacist', body: 'وصلت رسالة جديدة', createdAt: '2026-12-17', attachment: null }],
    });
  const hidden = vi.spyOn(document, 'hidden', 'get');
  hidden.mockReturnValue(false);
  render(<Detail item={item} staff={false} can path="/r" call={call} done={vi.fn()} />);
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(call).toHaveBeenCalledTimes(1);

  hidden.mockReturnValue(true);
  document.dispatchEvent(new Event('visibilitychange'));
  await act(async () => { await vi.advanceTimersByTimeAsync(30000); });
  expect(call).toHaveBeenCalledTimes(1);

  hidden.mockReturnValue(false);
  document.dispatchEvent(new Event('visibilitychange'));
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(call).toHaveBeenCalledTimes(2);
  expect(screen.getByText('وصلت رسالة جديدة')).toBeTruthy();
});

it('maps the unread treatment filter to the existing unread-only API contract', () => {
  expect(queueUrl('/treatment-requests', 'unread', false)).toBe('/treatment-requests?limit=100&unread=true');
  expect(queueUrl('/treatment-requests', 'needs_info', false)).toBe('/treatment-requests?limit=100&filter=needs_info');
  expect(queueUrl('/prescriptions', 'pending_review', true)).toBe('/prescriptions?limit=100&status=pending_review');
});
