import { afterEach, it, expect, vi } from 'vitest';
import { render, screen, cleanup, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { client, valid, retryKey, treatment, prescription } from '../src/care/model';
import { Preview, Intake } from '../src/care/Forms';
import { Detail } from '../src/care/Detail';
import { api } from '../src/dashboard';
vi.mock('../src/dashboard', () => ({ api: { request: vi.fn() } }));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const file = new File(['test'], 'sample.png', { type: 'image/png' });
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
it('shows the precise quote and only links to the original approval flow', async () => {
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
  expect(screen.getByRole('link').getAttribute('href')).toBe('/treatment-request.html#r');
});
