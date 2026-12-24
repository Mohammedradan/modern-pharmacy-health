/**
 * Order and fulfillment contracts for the versioned platform API.
 *
 * Field names and response shapes mirror the live endpoints exactly
 * (`GET /api/v1/orders`, `GET /api/v1/orders/:id`, `GET /api/v1/couriers`)
 * as parsed by `web/src/dispatch/model.ts` — including the snake_case fields
 * of the order detail payload. Pure types plus dependency-free vocabularies.
 */

export const ORDER_STATUSES = [
  'submitted',
  'under_review',
  'accepted',
  'preparing',
  'ready',
  'dispatched',
  'delivered',
  'rejected',
  'cancelled',
  'delivery_failed',
  'needs_revalidation',
] as const;

export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const ORDER_DELIVERY_METHODS = ['delivery', 'pickup'] as const;

export type OrderDeliveryMethod = (typeof ORDER_DELIVERY_METHODS)[number];

export const ORDER_HOLD_STATUSES = ['active', 'consumed', 'expired', 'released'] as const;

export type OrderHoldStatus = (typeof ORDER_HOLD_STATUSES)[number];

/** Quantities and money on the wire are digit strings, never JS numbers. */
export interface OrderQueueRow {
  id: string;
  orderNumber: string;
  status: OrderStatus;
  contactName: string;
  contactPhone: string | null;
  deliveryMethod: OrderDeliveryMethod;
  sortAt: string;
  /** Staff queue only: order has prescription-required lines without an approved prescription. */
  rxPending?: boolean | undefined;
  /** True when the order requires management approval (orders.approve). */
  approvalRequired?: boolean | undefined;
  /** Staff queue only: whether the current viewer may accept or reject this order. */
  canDecide?: boolean | undefined;
  /** Staff queue only: ISO timestamp since the order has been waiting for a decision. */
  waitingSince?: string | null | undefined;
  /** Exact badge when a request returns from a partner who rejected or did not respond. */
  partnerReturnBadge?: 'حوّل من شريك رفض' | 'حوّل من شريك لم يرد' | null | undefined;
  /** Staff queue only: the order was purchased through a partner wholesale catalog. */
  partnerWholesale?: boolean | undefined;
  /** Staff queue only: a partner routing marker is set on the order (open rows only carry it while the route is live). */
  routedToPartner?: boolean | undefined;
  /** Staff queue only: computed approval & next-responsible summary. */
  responsibility?: OrderResponsibilitySummary | null | undefined;
  address?: string | null | undefined;
  notes?: string | null | undefined;
}

/** GET /api/v1/orders?workspace=1 — the dispatch queue. */
export interface OrderQueueResponse {
  branchId: string;
  pageSize: number;
  rows: OrderQueueRow[];
  counts: Record<string, number>;
  total: number;
  review: boolean;
  approve?: boolean | undefined;
  dispatch: boolean;
  /** Active plan has partner routing enabled (the «تحويل إلى شريك» action gate). */
  partnerRoutingEnabled?: boolean | undefined;
}

export interface OrderDetailLine {
  id: string;
  name: string;
  sku: string;
  unit: string;
  enteredQuantityNumerator: string;
  enteredQuantityDenominator: string;
  quotedUnitPriceMinor: string | null;
  currencyCode: string;
  requiresPrescription: boolean;
}

export interface OrderEvent {
  eventType: string;
  toStatus: string | null;
  reason: string | null;
  occurredAt: string;
  actorName?: string | null | undefined;
  actorRoleLabel?: string | null | undefined;
}

export interface OrderResponsiblePerson {
  userId: string;
  displayName: string;
  roleLabel: string;
}

export interface OrderDecisionActor {
  userId: string | null;
  displayName: string;
  roleLabel: string;
  occurredAt: string;
  note: string | null;
  autoAccepted?: boolean | undefined;
}

export type OrderResponsibilityStepCode =
  | 'prescription_review'
  | 'order_approval'
  | 'order_review'
  | 'fulfillment_prepare'
  | 'fulfillment_ready'
  | 'pos_convert_sale'
  | 'pos_issue_invoice'
  | 'assign_courier'
  | 'dispatch_or_handover'
  | 'courier_delivery'
  | 'revalidation'
  | 'completed'
  | 'closed';

export interface OrderResponsibilityFollowUp {
  actionLabel: string;
  roleLabel: string;
  requiresApproval: boolean;
  people: OrderResponsiblePerson[];
}

export interface OrderNextResponsibility extends OrderResponsibilityFollowUp {
  stepCode: OrderResponsibilityStepCode;
  permissionCode: string | null;
  followUp: OrderResponsibilityFollowUp | null;
}

export interface OrderAfterAcceptResponsibility {
  actionLabel: string;
  roleLabel: string;
  people: OrderResponsiblePerson[];
}

export interface OrderResponsibilitySummary {
  accepted: boolean;
  awaitingApproval: boolean;
  rxPending: boolean;
  prescriptionApprovedBy: OrderDecisionActor | null;
  decisionBy: OrderDecisionActor | null;
  completedBy: OrderDecisionActor | null;
  next: OrderNextResponsibility;
  afterAccept: OrderAfterAcceptResponsibility | null;
  noteSummary: string;
  queueSummary: string;
}

export interface OrderStockHold {
  status: OrderHoldStatus;
  expiresAt: string;
}

export interface OrderFulfillment {
  id: string;
  status: string;
  deliveryMethod: OrderDeliveryMethod;
  courierUserId: string | null;
  courierName: string | null;
}

/** The posted sale (and its invoice, when issued) converted from this order. */
export interface OrderSaleLink {
  id: string;
  saleNumber: string;
  saleStatus: string;
  invoiceId: string | null;
  invoiceStatus: string | null;
  settlementStatus: string | null;
}

/** GET /api/v1/orders/:id?workspace=1 — the `order` object of the response. */
export interface OrderDetail {
  id: string;
  order_number: string;
  status: OrderStatus;
  branch_id: string;
  contact_name: string;
  contact_phone: string | null;
  delivery_method: OrderDeliveryMethod;
  submitted_at: string;
  delivery_address: string | null;
  delivery_notes: string | null;
  scale: number;
  handoverReady: boolean;
  hold: OrderStockHold | null;
  sale: OrderSaleLink | null;
  lines: OrderDetailLine[];
  events: OrderEvent[];
  fulfillment: OrderFulfillment | null;
  approval_required?: number | undefined;
  approvalRequired?: boolean | undefined;
  canDecide?: boolean | undefined;
  partnerReturnBadge?: 'حوّل من شريك رفض' | 'حوّل من شريك لم يرد' | null | undefined;
  /** Latest partner routing request for this order (staff workspace only). */
  partnerRouting?: OrderPartnerRouting | null | undefined;
  responsibility?: OrderResponsibilitySummary | null | undefined;
}

/** The live partner routing request attached to an order in the staff dialog. */
export interface OrderPartnerRouting {
  status: 'pending' | 'accepted' | 'rejected' | 'expired';
  expiresAt: string;
  decidedAt?: string | null | undefined;
  decisionReason?: string | null | undefined;
}

/** GET /api/v1/couriers?workspace=1 */
export interface CourierRoster {
  branchId: string;
  couriers: Courier[];
}

export interface Courier {
  id: string;
  displayName: string;
  phone: string | null;
}
