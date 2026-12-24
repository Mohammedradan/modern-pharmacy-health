/**
 * Runtime tests for the shared Zod contract layer: well-formed payloads parse
 * and corrupt payloads are rejected. Type-level identity between each schema
 * and its server contract is enforced at compile time inside the schema files
 * (`satisfies z.ZodType<T>` plus `Equals` assertions), so `npm run typecheck`
 * covers the branded types and discriminated unions statically.
 */
import { describe, expect, it } from 'vitest';
import {
  registrationOutcomeViewSchema,
  sessionIdentitySchema,
  sessionSchema,
} from '../src/contracts/auth';
import { orderQueueRowSchema, orderDetailSchema } from '../src/contracts/orders';
import { treatmentStageSchema } from '../src/contracts/treatment-requests';
import { createSaleBodySchema } from '../src/contracts/sales';
import { inventoryOverviewSchema, stockBalanceSchema } from '../src/contracts/inventory';
import { treatment, prescription } from '../src/care/model';
import {
  asBranchId,
  isBranchId,
  isNormalizedYemenPhone,
  asNormalizedYemenPhone,
} from '../../server/contracts/identifiers.js';
import {
  assertNever,
  CLOSED_TREATMENT_REQUEST_STATUSES,
  TREATMENT_REQUEST_STATUSES,
  type TreatmentRequestStage,
} from '../../server/contracts/treatment-requests.js';

const UUID = '550e8400-e29b-41d4-a716-446655440000';

describe('session contracts', () => {
  it('accepts a signed-in identity with roles, permissions and entity', () => {
    const parsed = sessionIdentitySchema.parse({
      authenticated: true,
      user: {
        id: UUID,
        roles: ['owner'],
        permissions: ['sales.sale.create'],
        entity: { categoryName: 'منشأة' },
      },
    });
    expect(parsed.authenticated).toBe(true);
  });

  it('accepts a guest session and the full profile', () => {
    expect(sessionIdentitySchema.parse({ authenticated: false }).authenticated).toBe(false);
    expect(
      sessionSchema.parse({
        authenticated: true,
        user: {
          id: UUID,
          display_name: 'أحمد',
          phone: '777777777',
          email: null,
          roles: ['branch_manager'],
          permissions: [],
          entity: {
            profileId: 'p',
            categoryCode: 'pharmacy',
            categoryName: 'صيدلية',
            status: 'active',
            businessName: null,
            landingRoute: null,
            enabledModules: [],
            themeAccent: null,
            icon: null,
          },
        },
      }).authenticated,
    ).toBe(true);
  });

  it('rejects corrupt identities: empty ids, unknown roles, malformed users', () => {
    expect(() =>
      sessionIdentitySchema.parse({
        authenticated: true,
        user: { id: '', roles: [], permissions: [], entity: null },
      }),
    ).toThrow();
    expect(() =>
      sessionIdentitySchema.parse({
        authenticated: true,
        user: { id: UUID, roles: ['superuser'], permissions: [], entity: null },
      }),
    ).toThrow();
    expect(() => sessionIdentitySchema.parse({ authenticated: true })).toThrow();
    expect(() => sessionIdentitySchema.parse({ authenticated: 'yes', user: {} })).toThrow();
    expect(() => sessionSchema.parse(null)).toThrow();
  });

  it('reads the registration outcome flags exactly as submit() does', () => {
    expect(
      registrationOutcomeViewSchema.parse({ authenticated: true }).authenticated,
    ).toBe(true);
    expect(
      registrationOutcomeViewSchema.parse({
        authenticated: false,
        approvalRequired: true,
        registrationStatus: 'pending',
      }).registrationStatus,
    ).toBe('pending');
    // Corrupt variants stay uncertain: the view schema rejects them.
    expect(() =>
      registrationOutcomeViewSchema.parse({
        authenticated: false,
        approvalRequired: true,
        registrationStatus: 'approved',
      }),
    ).toThrow();
    expect(() => registrationOutcomeViewSchema.parse({ authenticated: false })).toThrow();
    expect(() => registrationOutcomeViewSchema.parse({ authenticated: 'yes' })).toThrow();
    expect(() => registrationOutcomeViewSchema.parse({ authenticated: true, user: null })).not.toThrow();
  });
});

describe('order contracts', () => {
  const row = {
    id: UUID,
    orderNumber: '123',
    status: 'submitted',
    contactName: 'عميل',
    contactPhone: '777777777',
    deliveryMethod: 'pickup',
    sortAt: '2026-12-01T08:00:00.000Z',
    address: null,
    notes: null,
  };

  it('accepts a queue row and a detail document', () => {
    expect(orderQueueRowSchema.parse(row).status).toBe('submitted');
    const detail = orderDetailSchema.parse({
      id: UUID,
      order_number: '123',
      status: 'submitted',
      branch_id: UUID,
      contact_name: 'عميل',
      contact_phone: null,
      delivery_method: 'pickup',
      submitted_at: '2026-12-01T08:00:00.000Z',
      delivery_address: null,
      delivery_notes: null,
      scale: 0,
      handoverReady: false,
      hold: null,
      sale: null,
      lines: [],
      events: [],
      fulfillment: null,
    });
    expect(detail.lines).toEqual([]);
  });

  it('accepts null partnerReturnBadge from live workspace and detail responses', () => {
    expect(orderQueueRowSchema.parse({ ...row, partnerReturnBadge: null }).partnerReturnBadge).toBeNull();
    expect(
      orderDetailSchema.parse({
        id: UUID,
        order_number: '123',
        status: 'submitted',
        branch_id: UUID,
        contact_name: 'عميل',
        contact_phone: null,
        delivery_method: 'pickup',
        submitted_at: '2026-12-01T08:00:00.000Z',
        delivery_address: null,
        delivery_notes: null,
        scale: 0,
        handoverReady: false,
        hold: null,
        sale: null,
        lines: [],
        events: [],
        fulfillment: null,
        partnerReturnBadge: null,
      }).partnerReturnBadge,
    ).toBeNull();
  });

  it('accepts responsibility and event actor metadata on queue rows and order details and rejects malformed responsibility', () => {
    const responsibility = {
      accepted: true,
      awaitingApproval: false,
      rxPending: false,
      prescriptionApprovedBy: null,
      decisionBy: {
        userId: UUID,
        displayName: 'أحمد محمد',
        roleLabel: 'مدير الفرع',
        occurredAt: '2026-12-01T08:05:00.000Z',
        note: 'تم القبول بعد المراجعة',
        autoAccepted: false,
      },
      completedBy: null,
      next: {
        stepCode: 'fulfillment_prepare',
        actionLabel: 'بدء تجهيز الطلب',
        roleLabel: 'صيدلي / مدير الفرع',
        permissionCode: 'fulfillment.dispatch',
        requiresApproval: false,
        people: [{ userId: UUID, displayName: 'خالد صالح', roleLabel: 'صيدلي' }],
        followUp: null,
      },
      afterAccept: null,
      noteSummary: 'تمت الموافقة والقبول بواسطة: أحمد محمد (مدير الفرع) — المسؤول التالي عن الطلب: بدء تجهيز الطلب.',
      queueSummary: 'تم القبول: أحمد محمد ← التالي: بدء التجهيز (خالد صالح)',
    };
    expect(orderQueueRowSchema.parse({ ...row, responsibility }).responsibility?.next.stepCode).toBe('fulfillment_prepare');
    const detail = orderDetailSchema.parse({
      id: UUID,
      order_number: '123',
      status: 'accepted',
      branch_id: UUID,
      contact_name: 'عميل',
      contact_phone: null,
      delivery_method: 'pickup',
      submitted_at: '2026-12-01T08:00:00.000Z',
      delivery_address: null,
      delivery_notes: null,
      scale: 0,
      handoverReady: false,
      hold: null,
      sale: null,
      lines: [],
      events: [
        {
          eventType: 'accepted',
          fromStatus: 'under_review',
          toStatus: 'accepted',
          reason: 'تم القبول بعد المراجعة',
          actorName: 'أحمد محمد',
          actorRoleLabel: 'مدير الفرع',
          occurredAt: '2026-12-01T08:05:00.000Z',
        },
      ],
      fulfillment: null,
      responsibility,
    });
    expect(detail.events[0].actorName).toBe('أحمد محمد');
    expect(detail.responsibility?.decisionBy?.note).toBe('تم القبول بعد المراجعة');
    expect(() => orderQueueRowSchema.parse({ ...row, responsibility: { accepted: true } })).toThrow();
  });

  it('rejects corrupt orders: bad statuses, missing fields, malformed scales', () => {
    expect(() => orderQueueRowSchema.parse({ ...row, status: 'teleported' })).toThrow();
    expect(() => orderQueueRowSchema.parse({ ...row, deliveryMethod: 'carrier_pigeon' })).toThrow();
    expect(() => orderQueueRowSchema.parse({ ...row, orderNumber: undefined })).toThrow();
    expect(() => orderQueueRowSchema.parse({ ...row, sortAt: 7 })).toThrow();
    expect(() => orderQueueRowSchema.parse(null)).toThrow();
  });
});

describe('treatment request contracts', () => {
  const request = {
    id: UUID,
    branchId: UUID,
    orderId: null,
    createdAt: '2026-12-01T08:00:00.000Z',
    requestType: 'medicine_name',
    status: 'submitted',
    quoteVersion: 0,
    isClosed: false,
    displayStatus: 'submitted',
  };

  it('accepts valid requests and prescriptions', () => {
    expect(treatment.parse(request).status).toBe('submitted');
    expect(
      prescription.parse({
        id: UUID,
        branchId: UUID,
        status: 'in_review',
        submittedAt: '2026-12-01',
        orderId: null,
      }).orderId,
    ).toBeNull();
  });

  it('rejects corrupt requests: bad enums, missing dates, wrong shapes', () => {
    expect(() => treatment.parse({ ...request, status: 'delivered' })).toThrow();
    expect(() => treatment.parse({ ...request, requestType: 'car_repair' })).toThrow();
    expect(() => treatment.parse({ ...request, ageGroup: 'toddler' })).toThrow();
    expect(() => treatment.parse({ ...request, createdAt: undefined })).toThrow();
    expect(() => treatment.parse({ id: UUID })).toThrow();
    expect(() => prescription.parse({ ...request })).toThrow();
    expect(() => treatmentStageSchema.parse({ status: 'archived' })).toThrow();
  });
});

describe('sale and inventory contracts', () => {
  it('accepts one-line and multi-line sales', () => {
    const line = { productId: UUID, productUnitId: UUID, quantityNumerator: 1 };
    expect(createSaleBodySchema.parse({ currencyCode: 'YER', lines: [line] }).lines).toHaveLength(1);
    expect(createSaleBodySchema.parse({ currencyCode: 'YER', lines: [line, line] }).lines).toHaveLength(2);
  });

  it('rejects corrupt sales: empty lines, bad quantities, missing ids', () => {
    const line = { productId: UUID, productUnitId: UUID, quantityNumerator: 1 };
    expect(() => createSaleBodySchema.parse({ lines: [] })).toThrow();
    expect(() =>
      createSaleBodySchema.parse({ lines: [{ ...line, quantityNumerator: 'x' }] }),
    ).toThrow();
    expect(() =>
      createSaleBodySchema.parse({ lines: [{ ...line, productId: undefined }] }),
    ).toThrow();
    expect(() => createSaleBodySchema.parse({ lines: [line], currencyCode: 7 })).toThrow();
    expect(() => createSaleBodySchema.parse({ lines: undefined })).toThrow();
  });

  it('accepts inventory overviews and rejects corrupt stock payloads', () => {
    const balance = {
      product_id: UUID,
      sku: 'P-1',
      product_name: 'باراسيتامول',
      batch_number: null,
      expiry_date: null,
      is_expired: false,
      on_hand_base: '10',
      reserved_base: '2',
      available_base: '8',
      batch_id: UUID,
      location_id: UUID,
      location_name: 'رئيسي',
      location_code: 'MAIN',
      batch_status: 'active',
    };
    expect(
      inventoryOverviewSchema.parse({
        branchId: UUID,
        asOf: '2026-12-01T08:00:00.000Z',
        balances: [balance],
        batches: [],
        locations: [],
        alerts: { lowStockBase: 5, expiryDays: 90, lowStock: 1, nearExpiry: 0, alerts: [] },
      }).balances,
    ).toHaveLength(1);
    expect(() => stockBalanceSchema.parse({ ...balance, batch_status: 'ghost' })).toThrow();
    expect(() => stockBalanceSchema.parse({ ...balance, on_hand_base: 'abc' })).toThrow();
    expect(() => stockBalanceSchema.parse({ ...balance, sku: undefined })).toThrow();
    expect(() => inventoryOverviewSchema.parse({ branchId: UUID })).toThrow();
  });
});

describe('branded identifiers and treatment stages', () => {
  it('guards branded identifiers at runtime', () => {
    expect(isBranchId('b1')).toBe(true);
    expect(isBranchId('550e8400-e29b-41d4-a716-446655440000')).toBe(true);
    expect(isBranchId('bad id!')).toBe(false);
    expect(isBranchId('')).toBe(false);
    expect(asBranchId('branch-01')).toBe('branch-01');
    expect(asBranchId('with space')).toBeNull();
    expect(isNormalizedYemenPhone('+967771234567')).toBe(true);
    expect(isNormalizedYemenPhone('771234567')).toBe(false);
    expect(isNormalizedYemenPhone('+96777123456')).toBe(false);
    expect(asNormalizedYemenPhone('+967731234567')).toBe('+967731234567');
    expect(asNormalizedYemenPhone('731234567')).toBeNull();
  });

  it('maps every status to its discriminated stage and closed set', () => {
    const ref = {
      id: UUID,
      branchId: UUID,
      customerId: UUID,
      requestType: 'symptom_consultation',
    };
    const quoted = { quotedTotalMinor: '100', currencyCode: 'YER', quoteVersion: 1 };
    const fixtures: Record<string, object> = {
      submitted: { ...ref, status: 'submitted', createdAt: '2026-12-01' },
      under_review: { ...ref, status: 'under_review', createdAt: '2026-12-01', reviewedBy: null },
      needs_info: { ...ref, status: 'needs_info', createdAt: '2026-12-01', reviewedBy: 'u' },
      quoted: {
        ...ref,
        status: 'quoted',
        createdAt: '2026-12-01',
        quotedAt: '2026-12-01',
        quotedBy: 'u',
        ...quoted,
      },
      approved: { ...ref, status: 'approved', createdAt: '2026-12-01', approvedAt: '2026-12-02', ...quoted },
      converted_to_order: {
        ...ref,
        status: 'converted_to_order',
        createdAt: '2026-12-01',
        orderId: UUID,
        convertedAt: '2026-12-02',
        ...quoted,
      },
      rejected: { ...ref, status: 'rejected', createdAt: '2026-12-01', rejectionReason: 'غير متوفر' },
      cancelled: { ...ref, status: 'cancelled', createdAt: '2026-12-01', cancelledAt: '2026-12-02' },
    };
    for (const status of TREATMENT_REQUEST_STATUSES) {
      const stage = treatmentStageSchema.parse(fixtures[status]) as TreatmentRequestStage;
      expect(stage.status).toBe(status);
      const closed = (CLOSED_TREATMENT_REQUEST_STATUSES as readonly string[]).includes(status);
      if (closed) expect(['rejected', 'cancelled']).toContain(status);
    }
    // Cross-status corruption is rejected by the discriminated union.
    expect(() => treatmentStageSchema.parse({ ...fixtures.rejected, rejectionReason: undefined })).toThrow();
    expect(() => treatmentStageSchema.parse({ ...fixtures.submitted, status: 'archived' })).toThrow();
  });

  it('assertNever rejects unexpected discriminants at runtime', () => {
    expect(() => assertNever('nope' as never)).toThrow();
  });
});
