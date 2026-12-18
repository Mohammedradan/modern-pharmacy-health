import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { Diff } from '../src/settings/Audit';
import type { Page } from '../src/settings/model';

afterEach(cleanup);

it('localizes audit roles and statuses and formats base-currency amounts with the API scale', () => {
  const event: Page['events'][number] = {
    id: 'event-1',
    action: 'accounting.journal.posted',
    entityType: 'journal_entry',
    entityId: 'journal-1',
    actorName: 'المحاسب',
    actorUserId: 'user-1',
    branchId: 'branch-1',
    branchName: 'الفرع الرئيسي',
    reason: null,
    before: {
      debitBaseMinor: '10000',
      senderRole: 'system',
      status: 'draft',
      totalMinor: '500',
      currencyCode: 'YER',
      scale: 2,
    },
    after: {
      debitBaseMinor: '12500',
      senderRole: 'patient',
      status: 'posted',
      totalMinor: '750',
      currencyCode: 'YER',
      scale: 2,
    },
    occurredAt: '2026-12-18T08:00:00.000Z',
  };
  render(<Diff event={event} baseCurrency={{ code: 'YER', scale: 2 }} />);
  expect(screen.getByText('العميل')).toBeTruthy();
  expect(screen.getByText('مرحّل')).toBeTruthy();
  expect(screen.getByText('125.00 ر.ي')).toBeTruthy();
  expect(screen.getByText('7.50 ر.ي')).toBeTruthy();
  expect(screen.getByText('المدين بالعملة الأساسية')).toBeTruthy();
});

it('does not guess the decimal scale for an amount lacking currency metadata', () => {
  const event: Page['events'][number] = {
    id: 'event-2',
    action: 'finance.payment.posted',
    entityType: 'payment',
    entityId: 'payment-1',
    actorName: 'النظام',
    actorUserId: null,
    branchId: null,
    branchName: null,
    reason: null,
    before: null,
    after: { amountMinor: '12345' },
    occurredAt: '2026-12-18T08:00:00.000Z',
  };
  render(<Diff event={event} />);
  expect(screen.getByText('12,345 (وحدة صغرى)')).toBeTruthy();
});
