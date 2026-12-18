import { afterEach, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { Orders } from '../src/orders';

afterEach(cleanup);

it('shows the exact recent order amount using the currency and minor scale from the API', () => {
  render(<Orders rows={[{
    orderNumber: 'ORD-001',
    name: 'عميل تجريبي',
    status: 'submitted',
    submittedAt: '2026-12-18T08:00:00.000Z',
    totalMinor: '12500',
    currencyCode: 'YER',
    minorUnitScale: 2,
  }]} />);
  expect(screen.getAllByText('125.00 ر.ي')).toHaveLength(2);
  expect(screen.queryByText('غير متاح')).toBeNull();
});
