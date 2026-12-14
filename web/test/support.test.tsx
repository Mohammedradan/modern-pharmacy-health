import { afterEach, it, expect, vi } from 'vitest';
import { render, screen, cleanup, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  actions,
  base,
  changes,
  connection,
  needsReply,
  parseInbox,
  type Context,
  type Detail,
} from '../src/support/model';
import { Thread } from '../src/support/Support';
import { api } from '../src/dashboard';
vi.mock('../src/dashboard', () => ({ api: { request: vi.fn() } }));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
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
    '/support/tickets?workspace=1&selected=t&watch=1',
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
