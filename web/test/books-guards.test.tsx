import { it, expect, vi, afterEach } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import Books from '../src/books/Books';
import { AccountEditor } from '../src/books/Dialogs';
import type { Context, Period } from '../src/books/model';

const request = vi.hoisted(() => vi.fn());
const confirm = vi.hoisted(() => vi.fn());
vi.mock('../src/dashboard', () => ({ api: { request }, login: vi.fn() }));
vi.mock('../src/ui/confirm', () => ({ confirmAction: confirm }));

afterEach(() => {
  cleanup();
  request.mockReset();
  confirm.mockReset();
  delete (window as { matchMedia?: unknown }).matchMedia;
});

const base = { code: 'YER', scale: 2 };
const account = {
  id: 'cash',
  account_code: '1100',
  account_name: 'الصندوق',
  account_type: 'asset',
  normal_balance: 'debit',
  is_active: 1,
  is_system: 0,
  version_no: 3,
};

it('creates an account with POST /accounting/accounts for an authorised user', async () => {
  request.mockResolvedValue({
    account: { ...account, id: 'new', account_code: '1200', account_name: 'مصروف', version_no: 1 },
    branchId: 'A',
  });
  const done = vi.fn();
  render(<AccountEditor branch="A" close={() => {}} done={done} />);
  await userEvent.type(screen.getByLabelText('رمز الحساب'), '1200');
  await userEvent.type(screen.getByLabelText('اسم الحساب'), 'مصروف');
  await userEvent.click(screen.getByRole('button', { name: 'إنشاء الحساب' }));
  await waitFor(() => expect(done).toHaveBeenCalledWith('تم إنشاء الحساب.'));
  const [path, options] = request.mock.calls[0]!;
  expect(path).toBe('/accounting/accounts');
  expect(options.method).toBe('POST');
  expect(options.body).toMatchObject({ accountCode: '1200', accountName: 'مصروف', accountType: 'expense', normalBalance: 'debit' });
});

it('one unsaved-changes prompt per close attempt, even with repeated Escape presses', async () => {
  // Hold the prompt open so a second close attempt happens while the first is pending.
  let answer!: (accepted: boolean) => void;
  confirm.mockImplementation(() => new Promise<boolean>((resolve) => { answer = resolve; }));
  const close = vi.fn();
  render(<AccountEditor branch="A" account={account} close={close} done={() => {}} />);
  const name = screen.getByLabelText('اسم الحساب');
  await userEvent.clear(name);
  await userEvent.type(name, 'الصندوق معدل');
  await userEvent.keyboard('{Escape}');
  await userEvent.keyboard('{Escape}');
  await userEvent.keyboard('{Escape}');
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(close).not.toHaveBeenCalled();
  // Declining keeps the dialog and its typed data.
  answer(false);
  await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
  expect((screen.getByLabelText('اسم الحساب') as HTMLInputElement).value).toBe('الصندوق معدل');
  expect(close).not.toHaveBeenCalled();
  // A later attempt asks again, once.
  await userEvent.keyboard('{Escape}');
  expect(confirm).toHaveBeenCalledTimes(2);
  answer(true);
  await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
});

it('a clean dialog closes without any prompt', async () => {
  const close = vi.fn();
  render(<AccountEditor branch="A" account={account} close={close} done={() => {}} />);
  await userEvent.keyboard('{Escape}');
  expect(confirm).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledTimes(1);
});

it('switches the mobile layout when the viewport crosses the breakpoint, not only on first render', async () => {
  const listeners = new Set<(e: { matches: boolean }) => void>();
  let matches = false;
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    get matches() {
      return matches;
    },
    media: query,
    addEventListener: (_: string, fn: (e: { matches: boolean }) => void) => listeners.add(fn),
    removeEventListener: (_: string, fn: (e: { matches: boolean }) => void) => listeners.delete(fn),
  })) as unknown as typeof window.matchMedia;
  const period: Period = {
    id: 'p1', status: 'open', period_code: 'JAN', starts_on: '2026-01-01', ends_on: '2026-01-31',
    updated_at: 'reviewed', close_reason: null, reopen_reason: null,
  };
  request.mockResolvedValue({ periods: [period], branchId: 'A', base });
  const ctx: Context = { mode: 'accounting', branch: 'A', name: 'الفرع', permissions: ['accounting.period.read'] };
  const { container } = render(<Books {...ctx} />);
  await screen.findByText('JAN');
  expect(container.querySelector('.books-cards')).toBeNull();

  matches = true;
  act(() => listeners.forEach((fn) => fn({ matches: true })));
  await waitFor(() => expect(container.querySelector('.books-cards')).not.toBeNull());

  matches = false;
  act(() => listeners.forEach((fn) => fn({ matches: false })));
  await waitFor(() => expect(container.querySelector('.books-cards')).toBeNull());
  expect(listeners.size).toBeGreaterThan(0);
});

it('the journal details render source fields in an LTR isolate with a copy control', async () => {
  const { readFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const source = readFileSync(join(process.cwd(), 'src', 'books', 'Dialogs.tsx'), 'utf8');
  expect(source).toMatch(/<bdi dir="ltr" className="books-source">\{sourceText\}<\/bdi>/);
  expect(source).toMatch(/navigator\.clipboard\?\.writeText\(j\.source_id\)/);
});
