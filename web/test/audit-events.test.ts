import { expect, it } from 'vitest';
import { auditEntityLabels, auditEventLabels, auditFieldLabels } from '../src/settings/audit-events';

it('localizes audit actions from authentication, sales, inventory, finance, orders and customer care', () => {
  for (const action of [
    'auth.login',
    'staff.password_reset',
    'catalog.product.deactivated',
    'inventory.receipt.posted',
    'inventory.valuation.rebuilt',
    'sales.sale.posted',
    'finance.invoice.payment.posted',
    'order.under_review',
    'fulfillment.ready',
    'accounting.journal.posted',
    'inventory.stock.adjusted',
    'finance.invoice.issued',
    'fulfillment.delivery_failed',
    'customer.registration.approved',
    'support.ticket.status_changed',
    'treatment_request.prescription_verified',
    'entity.offer.published',
  ]) {
    expect(auditEventLabels[action]).toBeTruthy();
    expect(auditEventLabels[action]).toMatch(/[ء-ي]/);
  }
});

it('provides Arabic names for record types and common money fields without changing raw identifiers', () => {
  expect(auditEntityLabels.order).toBe('طلب');
  expect(auditEntityLabels.app_settings).toBe('إعدادات النظام');
  expect(auditFieldLabels.deliveryFeeMinor).toContain('الوحدة الصغرى');
  expect(auditFieldLabels.debitBaseMinor).toContain('العملة الأساسية');
  expect(auditFieldLabels.senderRole).toBe('صفة المرسل');
  expect(auditEntityLabels.unknown_record_type).toBeUndefined();
});
