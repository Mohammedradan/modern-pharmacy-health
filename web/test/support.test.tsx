import { afterEach, it, expect, vi } from 'vitest';
import { render, screen, cleanup, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  actions,
  base,
  changes,
  connection,
  matchesQuick,
  needsReply,
  parseInbox,
  problem,
  quickCounts,
  type Context,
  type Detail,
} from '../src/support/model';
import { Board, Thread, TicketRow } from '../src/support/Support';
import { api } from '../src/dashboard';
vi.mock('../src/dashboard', () => ({ api: { request: vi.fn() } }));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  Reflect.deleteProperty(window, 'matchMedia');
});
const patient: Context = { viewer: 'patient', branch: null, permissions: [] };
const agent: Context = { viewer: 'agent', branch: 'b', permissions: ['support.manage', 'support.reply'] };
const pharmacist: Context = {
  viewer: 'rx',
  branch: 'b',
  permissions: ['prescriptions.read', 'prescriptions.review'],
};
const ticket: Detail = {
  id: 't',
  branchId: 'b',
  status: 'open',
  subject: 'Training',
  category: 'delivery',
  revision: '1',
  orderNumber: null,
  updatedAt: '2026-12-13',
  messages: [
    {
      id: 'a',
      authorUserId: 'patient',
      authorName: 'Example',
      audience: 'customer',
      body: '<b>text</b>',
      createdAt: '2026-12-13',
    },
  ],
};
const inbox = { tickets: [ticket], viewerId: 'agent', branchId: 'b', detail: ticket, treatmentUnread: null };
it('rejects swapped accounts, branches, and late responses for another thread', () => {
  expect(() => parseInbox(inbox, patient, 't')).toThrow();
  expect(() => parseInbox(inbox, agent, 'another')).toThrow();
  expect(() => parseInbox({ ...inbox, tickets: [{ ...ticket, branchId: 'other' }] }, agent, 't')).toThrow();
});
it('keeps clinical and staff-only content out of ordinary support views', () => {
  expect(() => parseInbox({ ...inbox, detail: { ...ticket, category: 'clinical' } }, agent, 't')).toThrow();
  expect(() =>
    parseInbox(
      { ...inbox, detail: { ...ticket, messages: [{ ...ticket.messages[0], audience: 'staff' }] } },
      agent,
      't',
    ),
  ).toThrow();
  expect(base(pharmacist)).toBe('/support/clinical-tickets');
  expect(base(patient)).toBe('/customer/support/tickets');
  expect(actions(agent, { ...ticket, category: 'clinical' })).toEqual({ reply: false, change: false });
  expect(actions(pharmacist, { ...ticket, category: 'clinical' })).toEqual({ reply: true, change: true });
});
it('distinguishes tickets awaiting customer response from session updates', () => {
  expect(needsReply(ticket, false)).toBe(false);
  expect(needsReply(ticket, true)).toBe(true);
  expect(needsReply({ ...ticket, status: 'waiting_customer' }, false)).toBe(true);
  expect(changes(inbox, inbox)).toEqual([]);
  expect(changes(inbox, { ...inbox, tickets: [{ ...ticket, revision: '2' }] })).toEqual(['t']);
});
it('pins refresh to the viewer and active branch and requests non-touching watch reads', async () => {
  const request = vi.mocked(api.request).mockResolvedValue(inbox);
  await connection(agent).read('t', true);
  expect(request).toHaveBeenCalledWith(
    '/support/tickets?workspace=1&page=1&pageSize=25&selected=t&watch=1',
    expect.objectContaining({ expectedViewer: 'agent', expectedBranch: 'b', method: 'GET' }),
  );
});
it('retains a creation key across an uncertain retry, not after acknowledgment', async () => {
  const request = vi.mocked(api.request).mockRejectedValueOnce(Error()).mockResolvedValue({ ticket });
  const service = connection(patient);
  await expect(service.create({ subject: 'example' })).rejects.toThrow();
  await service.create({ subject: 'example' });
  await service.create({ subject: 'example' });
  const keys = request.mock.calls.map(([, options]) => options?.idempotencyKey);
  expect(keys[0]).toBeTruthy();
  expect(keys[1]).toBe(keys[0]);
  expect(keys[2]).not.toBe(keys[0]);
});
it('submits the observed revision to the clinical route', async () => {
  const send = vi.mocked(api.request).mockResolvedValue({ ok: true });
  await connection(pharmacist).update({ ...ticket, category: 'clinical' }, 'status', 'closed');
  expect(send).toHaveBeenCalledWith(
    '/support/clinical-tickets/t',
    expect.objectContaining({ method: 'PATCH', body: { expectedRevision: '1', status: 'closed' } }),
  );
});
it('does not erase a draft on arrival and requires review before sending', async () => {
  const user = userEvent.setup(),
    submit = vi.fn().mockResolvedValue(true);
  const ui = render(<Thread ctx={patient} ticket={ticket} busy={false} submit={submit} />);
  expect(screen.getByText('<b>text</b>')).toBeTruthy();
  await user.type(screen.getByRole('textbox'), 'My draft');
  ui.rerender(<Thread ctx={patient} ticket={{ ...ticket, revision: '2' }} busy={false} submit={submit} />);
  const send = screen.getByText('إرسال الرد');
  await user.click(send);
  expect(submit).not.toHaveBeenCalled();
  expect(screen.getByDisplayValue('My draft')).toBeTruthy();
  await user.click(screen.getByText(/راجعت التحديث/));
  await user.click(send);
  await waitFor(() => expect(submit).toHaveBeenCalledWith('reply', 'My draft'));
});
it('keeps resolved tickets read-only for the customer', () => {
  render(<Thread ctx={patient} ticket={{ ...ticket, status: 'resolved' }} busy={false} submit={vi.fn()} />);
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(screen.queryByRole('combobox')).toBeNull();
});

const row = (id: string, status: Detail['status'], extra: Partial<Detail> = {}): Detail => ({
  ...ticket,
  id,
  status,
  subject: 'Subject ' + id,
  messages: [],
  ...extra,
});
function deskInbox() {
  return {
    viewerId: 'agent',
    branchId: 'b',
    treatmentUnread: null,
    detail: null,
    tickets: [
      row('a', 'open'),
      row('w', 'in_progress'),
      row('c', 'waiting_customer'),
      row('r', 'resolved'),
      row('x', 'closed'),
    ],
  };
}
function narrowViewport() {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches: true,
      media: query,
      onchange: null,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
      dispatchEvent: () => false,
    }),
  });
}
it('counts the quick filters from the payload and keeps the session marker honest', () => {
  const tickets = deskInbox().tickets;
  expect(quickCounts(tickets, true, [])).toEqual({
    all: 5,
    needs: 1,
    in_progress: 1,
    waiting_customer: 1,
    done: 2,
    fresh: 0,
  });
  // A customer needs to act on tickets the staff is waiting on, never on 'open'.
  expect(quickCounts(tickets, false, [])).toMatchObject({ needs: 1 });
  expect(matchesQuick(tickets[0]!, 'needs', true, [])).toBe(true);
  expect(matchesQuick(tickets[0]!, 'needs', false, [])).toBe(false);
  expect(matchesQuick(tickets[3]!, 'done', true, [])).toBe(true);
  expect(matchesQuick(tickets[4]!, 'done', true, [])).toBe(true);
  expect(quickCounts(tickets, true, ['c'])).toMatchObject({ fresh: 1 });
  expect(matchesQuick(tickets[0]!, 'fresh', true, ['c'])).toBe(false);
  expect(matchesQuick(tickets[1]!, '', true, ['c'])).toBe(true);
});
it('shows the linked customer, order and phone on the queue row', () => {
  const ui = render(
    <TicketRow
      ticket={{ ...ticket, customerName: 'سالم', orderNumber: 'ORD-2026-0001', customerPhone: '+967 777 123 456' }}
      selected={false}
      busy={false}
      fresh
      onSelect={vi.fn()}
    />,
  );
  expect(screen.getByText('سالم')).toBeTruthy();
  expect(screen.getByText('ORD-2026-0001').closest('bdi')?.getAttribute('dir')).toBe('ltr');
  expect(screen.getByText('+967 777 123 456').closest('bdi')?.getAttribute('dir')).toBe('ltr');
  expect(screen.getByText('تحديث')).toBeTruthy();
  const button = screen.getByRole('button');
  expect(button.getAttribute('aria-pressed')).toBe('false');
  expect(button.textContent).toContain('Training');
  ui.rerender(
    <TicketRow ticket={{ ...ticket, customerName: 'سالم' }} selected busy={false} fresh={false} onSelect={vi.fn()} />,
  );
  // The phone is optional: the customer view keeps the row without it.
  expect(screen.queryByText(/هاتف/)).toBeNull();
  expect(screen.getByRole('button').getAttribute('aria-pressed')).toBe('true');
  expect(screen.queryByText('تحديث')).toBeNull();
});
it('shows the same linkage and an isolated date in the conversation header', () => {
  render(
    <Thread
      ctx={agent}
      ticket={{ ...ticket, customerName: 'سالم', orderNumber: 'ORD-1', customerPhone: '+967 700 000 001' }}
      busy={false}
      submit={vi.fn()}
    />,
  );
  const meta = document.querySelector('.desk-meta');
  expect(meta?.textContent).toContain('سالم');
  expect(screen.getByText('ORD-1').closest('bdi')?.getAttribute('dir')).toBe('ltr');
  expect(screen.getByText('+967 700 000 001').closest('bdi')?.getAttribute('dir')).toBe('ltr');
  expect(document.querySelector('.desk-bubble small bdi')?.getAttribute('dir')).toBe('ltr');
});
it('filters the queue with in-memory chips without asking the server again', async () => {
  const user = userEvent.setup(),
    payload = deskInbox();
  const request = vi.mocked(api.request).mockResolvedValue(payload);
  render(<Board ctx={agent} />);
  const group = await screen.findByRole('group', { name: 'فلاتر سريعة' });
  expect(request).toHaveBeenCalledTimes(1);
  const chip = (label: string) => within(group).getByRole('button', { name: new RegExp(label) });
  expect(chip('الكل').textContent).toContain('5');
  expect(chip('بحاجة لردّي').textContent).toContain('1');
  expect(chip('قيد المتابعة').textContent).toContain('1');
  expect(chip('بانتظار العميل').textContent).toContain('1');
  expect(chip('منتهية').textContent).toContain('2');
  expect(chip('تحديثات جديدة').textContent).toContain('0');
  await user.click(chip('منتهية'));
  expect(chip('منتهية').getAttribute('aria-pressed')).toBe('true');
  expect(screen.getByText('Subject r')).toBeTruthy();
  expect(screen.getByText('Subject x')).toBeTruthy();
  expect(screen.queryByText('Subject a')).toBeNull();
  expect(request).toHaveBeenCalledTimes(1);
  await user.click(screen.getByText('مسح الفلاتر'));
  expect(screen.getByText('Subject a')).toBeTruthy();
  expect(chip('الكل').getAttribute('aria-pressed')).toBe('true');
  expect(request).toHaveBeenCalledTimes(1);
});
it('shows a skeleton while loading and an explicit timeout retry that reloads the inbox', async () => {
  const request = vi.mocked(api.request);
  let rejectFirst!: (reason: unknown) => void;
  request.mockImplementationOnce(() => new Promise((_, reject) => { rejectFirst = reject; }))
    .mockResolvedValueOnce(deskInbox());
  const user = userEvent.setup();
  render(<Board ctx={agent} />);
  expect(screen.getByRole('status', { name: 'تحميل محادثات الدعم' })).toBeTruthy();
  rejectFirst(new DOMException('Timed out', 'AbortError'));
  expect(await screen.findByText(/انتهت مهلة تحميل الدعم الفني/)).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'إعادة المحاولة' }));
  expect(await screen.findByRole('group', { name: 'فلاتر سريعة' })).toBeTruthy();
  expect(request).toHaveBeenCalledTimes(2);
  expect(problem(new DOMException('Timed out', 'AbortError'))).toContain('انتهت مهلة');
});

it('renders pagination controls and requests the next support page', async () => {
  const request = vi.mocked(api.request).mockImplementation(async (path: string) => ({
    ...deskInbox(),
    pagination: { page: String(path).includes('page=2') ? 2 : 1, pageSize: 25, total: 40, pages: 2 },
  }));
  const user = userEvent.setup();
  render(<Board ctx={agent} />);
  expect(await screen.findByText('صفحة 1 من 2 · 40 تذكرة')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'التالي' }));
  expect(await screen.findByText('صفحة 2 من 2 · 40 تذكرة')).toBeTruthy();
  expect(request.mock.calls.some(([path]) => String(path).includes('page=2&pageSize=25'))).toBe(true);
  expect((screen.getByRole('button', { name: 'التالي' }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole('button', { name: 'السابق' }) as HTMLButtonElement).disabled).toBe(false);
});

it('mounts one organised pane below 820px instead of duplicating the board', async () => {
  narrowViewport();
  const user = userEvent.setup(),
    payload = deskInbox();
  vi.mocked(api.request).mockImplementation(async (path: string) => {
    const selected = /selected=([^&]+)/.exec(String(path))?.[1] ?? '';
    return { ...payload, detail: selected ? (payload.tickets.find((t) => t.id === selected) ?? null) : null };
  });
  render(<Board ctx={agent} />);
  await screen.findByRole('group', { name: 'فلاتر سريعة' });
  expect(screen.queryByText('اختر تذكرة لعرض المحادثة')).toBeNull();
  await user.click(screen.getByRole('button', { name: /Subject a/ }));
  expect(await screen.findByRole('button', { name: 'العودة للقائمة' })).toBeTruthy();
  expect(screen.queryByRole('group', { name: 'فلاتر سريعة' })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'العودة للقائمة' }));
  expect(await screen.findByRole('group', { name: 'فلاتر سريعة' })).toBeTruthy();
});
