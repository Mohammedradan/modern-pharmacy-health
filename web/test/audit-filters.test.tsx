import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Audit } from '../src/settings/Audit';
import type { Page, Service } from '../src/settings/model';

afterEach(cleanup);

const page: Page = {
  events: [
    {
      id: 'e1',
      action: 'sales.sale.cancelled',
      entityType: 'sale',
      entityId: 'sale-1',
      actorName: 'أمين الصندوق',
      actorUserId: 'user-1',
      branchId: 'A',
      branchName: 'الفرع الرئيسي',
      reason: 'خطأ إدخال',
      before: { status: 'posted' },
      after: { status: 'cancelled' },
      occurredAt: '2026-12-26T09:00:00.000Z',
    },
  ],
  nextCursor: null,
  baseCurrency: { code: 'YER', scale: 2 },
};

function service() {
  const logs = vi.fn().mockResolvedValue(page);
  return { logs, fake: { logs } as unknown as Service };
}

it('filters sensitive operations as one server-side actions list', async () => {
  const user = userEvent.setup();
  const { logs, fake } = service();
  render(<Audit service={fake} />);
  await screen.findByText('إلغاء عملية بيع');
  expect(logs).toHaveBeenLastCalledWith({}, undefined);

  const cancel = screen.getByRole('button', { name: /إلغاء فواتير البيع/ });
  expect(cancel.getAttribute('aria-pressed')).toBe('false');
  await user.click(cancel);
  await waitFor(() =>
    expect(logs).toHaveBeenLastCalledWith({ actions: 'sales.sale.cancelled' }, undefined),
  );
  expect(screen.getByRole('button', { name: /إلغاء فواتير البيع/ }).getAttribute('aria-pressed')).toBe('true');

  await user.click(screen.getByRole('button', { name: /تعديل الأسعار/ }));
  await waitFor(() =>
    expect(logs).toHaveBeenLastCalledWith(
      { actions: 'sales.sale.cancelled,catalog.price.changed,catalog.branch_price.created' },
      undefined,
    ),
  );

  // Pressing the active group again removes exactly its own actions.
  await user.click(screen.getByRole('button', { name: /إلغاء فواتير البيع/ }));
  await waitFor(() =>
    expect(logs).toHaveBeenLastCalledWith(
      { actions: 'catalog.price.changed,catalog.branch_price.created' },
      undefined,
    ),
  );
});

it('sends a typed action alone, ignoring any still-selected group', async () => {
  const user = userEvent.setup();
  const { logs, fake } = service();
  render(<Audit service={fake} />);
  await screen.findByText('إلغاء عملية بيع');
  await user.click(screen.getByRole('button', { name: /ترحيل سندات الاستلام/ }));
  await waitFor(() => expect(logs).toHaveBeenLastCalledWith({ actions: 'inventory.receipt.posted' }, undefined));

  // A typed operation wins: legacy single-action filter and groups never mix.
  await user.type(screen.getByLabelText(/نوع الإجراء/), 'catalog.price.changed');
  await user.click(screen.getByRole('button', { name: 'تصفية' }));
  await waitFor(() => expect(logs).toHaveBeenLastCalledWith({ action: 'catalog.price.changed' }, undefined));
});

it('filters by employee and date and keeps the values after the request', async () => {
  const user = userEvent.setup();
  const { logs, fake } = service();
  render(<Audit service={fake} />);
  const actor = await screen.findByLabelText(/منفّذ الإجراء/);
  await user.type(actor, 'أمين الصندوق');
  fireEvent.change(screen.getByLabelText('من تاريخ'), { target: { value: '2026-12-01' } });
  fireEvent.change(screen.getByLabelText('إلى تاريخ'), { target: { value: '2026-12-27' } });
  await user.click(screen.getByRole('button', { name: 'تصفية' }));
  await waitFor(() =>
    expect(logs).toHaveBeenLastCalledWith(
      { actor: 'أمين الصندوق', from: '2026-12-01', to: '2026-12-27' },
      undefined,
    ),
  );
  // Remounting the fields on an applied filter keeps the form readable.
  expect(screen.getByLabelText<HTMLInputElement>(/منفّذ الإجراء/).value).toBe('أمين الصندوق');
  expect(screen.getByLabelText<HTMLInputElement>('من تاريخ').value).toBe('2026-12-01');

  await user.click(screen.getByRole('button', { name: 'مسح' }));
  await waitFor(() => expect(logs).toHaveBeenLastCalledWith({}, undefined));
  expect(screen.getByLabelText<HTMLInputElement>(/منفّذ الإجراء/).value).toBe('');
});

it('blocks a reversed date range before asking the server', async () => {
  const user = userEvent.setup();
  const { logs, fake } = service();
  render(<Audit service={fake} />);
  await screen.findByText('إلغاء عملية بيع');
  fireEvent.change(screen.getByLabelText('من تاريخ'), { target: { value: '2026-12-27' } });
  fireEvent.change(screen.getByLabelText('إلى تاريخ'), { target: { value: '2026-12-01' } });
  await user.click(screen.getByRole('button', { name: 'تصفية' }));
  expect(await screen.findByText('تاريخ البداية بعد تاريخ النهاية.')).toBeTruthy();
  expect(logs).toHaveBeenCalledTimes(1);
});

it('opens already narrowed to every sensitive operation with #sensitive', async () => {
  location.hash = '#sensitive';
  try {
    const { fake, logs } = service();
    render(<Audit service={fake} />);
    await screen.findByText('إلغاء عملية بيع');
    expect(logs).toHaveBeenLastCalledWith(
      { actions: 'sales.sale.cancelled,catalog.price.changed,catalog.branch_price.created,inventory.receipt.posted,role.permissions.updated,user.role.assigned,user.role.revoked' },
      undefined,
    );
    // Every group chip starts pressed, so one tap can remove just its actions.
    for (const name of [/إلغاء فواتير البيع/, /تعديل الأسعار/, /ترحيل سندات الاستلام/, /تغيير صلاحيات الموظفين/])
      expect(screen.getByRole('button', { name }).getAttribute('aria-pressed')).toBe('true');
  } finally {
    location.hash = '';
  }
});

it('starts unfiltered without the deep link', async () => {
  location.hash = '';
  const { fake, logs } = service();
  render(<Audit service={fake} />);
  await screen.findByText('إلغاء عملية بيع');
  expect(logs).toHaveBeenLastCalledWith({}, undefined);
});
