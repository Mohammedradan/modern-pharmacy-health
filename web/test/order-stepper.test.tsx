import { expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { orderProgress, OrderStepper } from '../src/orders/OrderStepper';

it('marks only the status-derived workflow steps without assigning event times', () => {
  const progress = orderProgress('ready', 'delivery');
  expect(progress.steps.map((step) => step.state)).toEqual([
    'complete', 'complete', 'complete', 'current', 'upcoming', 'upcoming',
  ]);
  expect(progress.steps).toHaveLength(6);
  render(<OrderStepper status="ready" method="delivery" />);
  const stepper = screen.getAllByRole('region', { name: 'تتبع حالة الطلب' }).at(-1)!;
  expect(within(stepper).getByText('جاهز للتوصيل').closest('li')?.getAttribute('aria-current')).toBe('step');
  expect(within(stepper).getByText(/سجل أوقات انتقال الطلب غير متاح/)).toBeTruthy();
  expect(stepper.querySelectorAll('time')).toHaveLength(0);
});

it('uses a pickup-specific final path, omits approval step when not required, and identifies failed delivery', () => {
  const pickup = orderProgress('delivered', 'pickup');
  expect(pickup.steps.map((step) => step.label)).toEqual([
    'موافقة الإدارة', 'قُبل الطلب', 'تجهيز الطلب', 'جاهز للاستلام', 'تم الاستلام من الفرع',
  ]);
  const autoStandard = orderProgress('preparing', 'delivery', false);
  expect(autoStandard.steps.map((step) => step.label)).toEqual([
    'قُبل الطلب', 'تجهيز الطلب', 'جاهز للتوصيل', 'خرج للتسليم', 'تم التسليم',
  ]);
  expect(autoStandard.steps.find((step) => step.key === 'preparing')?.state).toBe('current');
  const autoRx = orderProgress('under_review', 'delivery', false);
  expect(autoRx.steps[0]?.label).toBe('اعتماد الصيدلي');
  expect(autoRx.steps[0]?.state).toBe('current');
  const failed = orderProgress('delivery_failed', 'delivery');
  expect(failed.steps.find((step) => step.key === 'dispatched')?.state).toBe('issue');
  expect(failed.message).toContain('تعذّر التسليم');
});

it('does not invent progress when the current state cannot establish prior milestones', () => {
  for (const status of ['needs_revalidation', 'cancelled', 'rejected', 'unknown']) {
    const progress = orderProgress(status, 'delivery');
    expect(progress.steps).toEqual([]);
    expect(progress.message).not.toBe('');
  }
  render(<OrderStepper status="needs_revalidation" method="delivery" />);
  expect(screen.getByRole('status').textContent).toContain('يحتاج الطلب إلى إعادة التحقق');
});

it('renders only timestamps supplied by real administrative order events', () => {
  render(<OrderStepper
    status="ready"
    method="delivery"
    events={[
      { toStatus: 'under_review', occurredAt: '2026-12-18T08:05:00.000Z' },
      { toStatus: 'ready', occurredAt: '2026-12-18T08:30:00.000Z' },
    ]}
  />);
  const stepper = screen.getAllByRole('region', { name: 'تتبع حالة الطلب' }).at(-1)!;
  expect(stepper.querySelectorAll('time')).toHaveLength(2);
  expect(stepper.querySelector('time[datetime="2026-12-18T08:30:00.000Z"]')).toBeTruthy();
});
