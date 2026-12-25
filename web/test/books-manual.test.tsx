import { it, expect, vi, afterEach } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { JournalEditor, Journal, ReverseJournal } from '../src/books/Dialogs';
import {
  buildDraftPayload,
  checkDraft,
  journalState,
  minorToInput,
  newLine,
  rangeError,
  reverseReason,
  toMinor,
  type DraftLine,
} from '../src/books/journal-draft';

const request = vi.hoisted(() => vi.fn());
const confirm = vi.hoisted(() => vi.fn());
vi.mock('../src/dashboard', () => ({ api: { request }, login: vi.fn() }));
vi.mock('../src/ui/confirm', () => ({ confirmAction: confirm }));

afterEach(() => {
  cleanup();
  request.mockReset();
  confirm.mockReset();
});

const base = { code: 'YER', scale: 2 };
const accounts = [
  { id: 'cash', account_code: '1100', account_name: 'الصندوق', account_type: 'asset', normal_balance: 'debit', is_active: 1, is_system: 1, version_no: 1 },
  { id: 'equity', account_code: '3100', account_name: 'رأس المال', account_type: 'equity', normal_balance: 'credit', is_active: 1, is_system: 1, version_no: 1 },
];

function line(seed: Partial<DraftLine>): DraftLine {
  return { ...newLine(), ...seed };
}

it('parses major-unit amounts exactly and rejects malformed ones', () => {
  expect(toMinor('12.50', 2)).toBe(1250n);
  expect(toMinor('7', 2)).toBe(700n);
  expect(toMinor('', 2)).toBe(0n);
  expect(toMinor('1.005', 2)).toBeNull();
  expect(toMinor('1.5', 0)).toBeNull();
  expect(toMinor('12', 0)).toBe(12n);
  expect(minorToInput('1250', 2)).toBe('12.50');
  expect(minorToInput('0', 2)).toBe('');
  expect(minorToInput('5', 2)).toBe('0.05');
});

it('blocks unbalanced, incomplete and two-sided lines before any request', () => {
  const unbalanced = checkDraft([line({ accountId: 'cash', debit: '10' }), line({ accountId: 'equity', credit: '9' })], 2);
  expect(unbalanced.balanced).toBe(false);
  expect(unbalanced.difference).toBe(100n);
  expect(unbalanced.errors.join(' ')).toContain('غير متوازن');

  const both = checkDraft([line({ accountId: 'cash', debit: '5', credit: '5' }), line({ accountId: 'equity', credit: '5' })], 2);
  expect(both.errors.join(' ')).toContain('وليس كليهما');

  const ok = checkDraft([line({ accountId: 'cash', debit: '25' }), line({ accountId: 'equity', credit: '25' })], 2);
  expect(ok.balanced).toBe(true);
  expect(buildDraftPayload({ postingDate: '2026-06-10', description: ' قيد ', lines: [line({ accountId: 'cash', debit: '25' }), line({ accountId: 'equity', credit: '25', memo: 'رأس' })] }, 2))
    .toEqual({
      postingDate: '2026-06-10',
      description: 'قيد',
      lines: [
        { accountId: 'cash', debitBaseMinor: '2500', creditBaseMinor: '0' },
        { accountId: 'equity', debitBaseMinor: '0', creditBaseMinor: '2500', memo: 'رأس' },
      ],
    });
});

it('validates ranges, reversal reasons and the journal visual state', () => {
  expect(rangeError('2026-06-10', '2026-06-01')).toContain('تاريخ النهاية');
  expect(rangeError('2026-06-01', '2026-06-10')).toBe('');
  expect(rangeError('2026-02-31', '2026-06-10')).not.toBe('');
  expect(reverseReason('   ')).not.toBe('');
  expect(reverseReason('تصحيح خطأ في الحساب')).toBe('');
  expect(journalState('draft', false)).toBe('draft');
  expect(journalState('posted', true)).toBe('reversed');
  expect(journalState('posted', false)).toBe('posted');
});

it('keeps the post action disabled until the manual journal balances', async () => {
  request.mockImplementation(async (path: string) => {
    if (path.startsWith('/accounting/accounts')) return { accounts, base, branchId: 'A' };
    throw new Error('unexpected ' + path);
  });
  render(<JournalEditor branch="A" base={base} permissions={['accounting.journal.post']} close={() => {}} done={() => {}} />);
  const post = await screen.findByRole('button', { name: 'ترحيل القيد' });
  expect((post as HTMLButtonElement).disabled).toBe(true);
  await userEvent.selectOptions(screen.getByLabelText(/^الحساب 1/), 'cash');
  await userEvent.selectOptions(screen.getByLabelText(/^الحساب 2/), 'equity');
  const debit = screen.getAllByLabelText('مدين')[0]!;
  await userEvent.type(debit, '40');
  expect((post as HTMLButtonElement).disabled).toBe(true);
  const credit = screen.getAllByLabelText('دائن')[1]!;
  await userEvent.type(credit, '40');
  expect(screen.getByText('متوازن')).toBeTruthy();
  expect((post as HTMLButtonElement).disabled).toBe(false);
});

it('cancelling the reversal confirmation returns to the dialog and sends nothing', async () => {
  confirm.mockResolvedValue(false);
  render(<ReverseJournal branch="A" journal={{ id: 'J1', journal_number: 'JRN-00000007' }} close={() => {}} done={() => {}} />);
  await userEvent.type(screen.getByLabelText('سبب العكس'), 'خطأ في الحساب');
  await userEvent.click(screen.getByRole('button', { name: 'مراجعة وعكس' }));
  await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
  // The dialog returns with its reason intact and no request was sent.
  expect((await screen.findByLabelText('سبب العكس') as HTMLInputElement | HTMLTextAreaElement).value).toBe('خطأ في الحساب');
  expect(request).not.toHaveBeenCalled();
});

it('accepted reversal posts with the reason and the posting date only', async () => {
  confirm.mockResolvedValue(true);
  request.mockResolvedValue({ reversal: { journalId: 'J1', reversalJournalId: 'J2', journalNumber: 'JRN-00000008', status: 'posted' }, branchId: 'A' });
  const done = vi.fn();
  render(<ReverseJournal branch="A" journal={{ id: 'J1', journal_number: 'JRN-00000007' }} close={() => {}} done={done} />);
  await userEvent.type(screen.getByLabelText('سبب العكس'), 'تصحيح');
  await userEvent.click(screen.getByRole('button', { name: 'مراجعة وعكس' }));
  await waitFor(() => expect(done).toHaveBeenCalled());
  const [path, options] = request.mock.calls[0]!;
  expect(path).toBe('/accounting/journals/J1/reverse');
  expect(options.method).toBe('POST');
  expect(options.body).toEqual({ postingDate: expect.any(String), reason: 'تصحيح', expectedBranchId: 'A' });
});

it('shows reverse only for posted journals the user may reverse', async () => {
  const journal = {
    journal: {
      id: 'J1', journal_number: 'JRN-00000007', posting_date: '2026-06-10', description: 'بيع', status: 'posted',
      posting_kind: 'manual', source_type: 'manual', source_id: 'J1', posted_at: '2026-06-10T10:00:00.000Z',
      created_at: '2026-06-10T09:00:00.000Z', created_by_name: 'أحمد', posted_by_name: 'أحمد',
      reversedBy: null, reversalOf: null,
      lines: [
        { line_no: 1, account_id: 'cash', account_code: '1100', account_name: 'الصندوق', transaction_currency: 'YER', debit_base_minor: '100', credit_base_minor: '0', memo: null },
        { line_no: 2, account_id: 'equity', account_code: '3100', account_name: 'رأس المال', transaction_currency: 'YER', debit_base_minor: '0', credit_base_minor: '100', memo: null },
      ],
    },
    base, branchId: 'A',
  };
  request.mockResolvedValue(journal);
  const { unmount } = render(<Journal branch="A" id="J1" permissions={['accounting.journal.read']} close={() => {}} changed={() => {}} edit={() => {}} reverse={() => {}} open={() => {}} />);
  await screen.findByText('رقم القيد:');
  expect(screen.queryByRole('button', { name: 'عكس القيد' })).toBeNull();
  unmount();
  render(<Journal branch="A" id="J1" permissions={['accounting.journal.reverse']} close={() => {}} changed={() => {}} edit={() => {}} reverse={() => {}} open={() => {}} />);
  expect(await screen.findByRole('button', { name: 'عكس القيد' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'تعديل المسودة' })).toBeNull();
});
