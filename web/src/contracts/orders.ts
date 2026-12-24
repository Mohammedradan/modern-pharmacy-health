/**
 * Zod schemas for the order/dispatch API responses, bound to the shared
 * server contracts so any drift breaks `tsc` immediately. Runtime validation
 * matches `web/src/dispatch/model.ts` field for field.
 */
import { z } from 'zod';
import {
  ORDER_DELIVERY_METHODS,
  ORDER_HOLD_STATUSES,
  ORDER_STATUSES,
  type Courier,
  type CourierRoster,
  type OrderAfterAcceptResponsibility,
  type OrderDecisionActor,
  type OrderDetail,
  type OrderDetailLine,
  type OrderDeliveryMethod,
  type OrderEvent,
  type OrderFulfillment,
  type OrderHoldStatus,
  type OrderNextResponsibility,
  type OrderPartnerRouting,
  type OrderQueueResponse,
  type OrderQueueRow,
  type OrderResponsibilityFollowUp,
  type OrderResponsibilityStepCode,
  type OrderResponsibilitySummary,
  type OrderResponsiblePerson,
  type OrderSaleLink,
  type OrderStatus,
  type OrderStockHold,
} from '../../../server/contracts/orders.js';
import { Expect, Equals, digits } from './shared';

export const orderStatus = z.enum(ORDER_STATUSES);
type _orderStatus = Expect<Equals<z.infer<typeof orderStatus>, OrderStatus>>;

export const orderDeliveryMethod = z.enum(ORDER_DELIVERY_METHODS);
type _deliveryMethod = Expect<Equals<z.infer<typeof orderDeliveryMethod>, OrderDeliveryMethod>>;

export const orderHoldStatus = z.enum(ORDER_HOLD_STATUSES);
type _holdStatus = Expect<Equals<z.infer<typeof orderHoldStatus>, OrderHoldStatus>>;

const text = z.string();
const optional = text.nullable();

export const orderResponsiblePersonSchema = z.object({
  userId: text,
  displayName: text,
  roleLabel: text,
}) satisfies z.ZodType<OrderResponsiblePerson>;
type _responsiblePersonExact = Expect<Equals<z.infer<typeof orderResponsiblePersonSchema>, OrderResponsiblePerson>>;

export const orderDecisionActorSchema = z.object({
  userId: text.nullable(),
  displayName: text,
  roleLabel: text,
  occurredAt: text,
  note: text.nullable(),
  autoAccepted: z.boolean().optional(),
}) satisfies z.ZodType<OrderDecisionActor>;
type _decisionActorExact = Expect<Equals<z.infer<typeof orderDecisionActorSchema>, OrderDecisionActor>>;

export const orderResponsibilityStepCodeSchema = z.enum([
  'prescription_review',
  'order_approval',
  'order_review',
  'fulfillment_prepare',
  'fulfillment_ready',
  'pos_convert_sale',
  'pos_issue_invoice',
  'assign_courier',
  'dispatch_or_handover',
  'courier_delivery',
  'revalidation',
  'completed',
  'closed',
]);
type _stepCodeExact = Expect<Equals<z.infer<typeof orderResponsibilityStepCodeSchema>, OrderResponsibilityStepCode>>;

export const orderResponsibilityFollowUpSchema = z.object({
  actionLabel: text,
  roleLabel: text,
  requiresApproval: z.boolean(),
  people: z.array(orderResponsiblePersonSchema),
}) satisfies z.ZodType<OrderResponsibilityFollowUp>;
type _followUpExact = Expect<Equals<z.infer<typeof orderResponsibilityFollowUpSchema>, OrderResponsibilityFollowUp>>;

export const orderNextResponsibilitySchema = z.object({
  stepCode: orderResponsibilityStepCodeSchema,
  actionLabel: text,
  roleLabel: text,
  permissionCode: text.nullable(),
  requiresApproval: z.boolean(),
  people: z.array(orderResponsiblePersonSchema),
  followUp: orderResponsibilityFollowUpSchema.nullable(),
}) satisfies z.ZodType<OrderNextResponsibility>;
type _nextRespExact = Expect<Equals<z.infer<typeof orderNextResponsibilitySchema>, OrderNextResponsibility>>;

export const orderAfterAcceptResponsibilitySchema = z.object({
  actionLabel: text,
  roleLabel: text,
  people: z.array(orderResponsiblePersonSchema),
}) satisfies z.ZodType<OrderAfterAcceptResponsibility>;
type _afterAcceptExact = Expect<Equals<z.infer<typeof orderAfterAcceptResponsibilitySchema>, OrderAfterAcceptResponsibility>>;

export const orderResponsibilitySummarySchema = z.object({
  accepted: z.boolean(),
  awaitingApproval: z.boolean(),
  rxPending: z.boolean(),
  prescriptionApprovedBy: orderDecisionActorSchema.nullable(),
  decisionBy: orderDecisionActorSchema.nullable(),
  completedBy: orderDecisionActorSchema.nullable(),
  next: orderNextResponsibilitySchema,
  afterAccept: orderAfterAcceptResponsibilitySchema.nullable(),
  noteSummary: text,
  queueSummary: text,
}) satisfies z.ZodType<OrderResponsibilitySummary>;
type _respSummaryExact = Expect<Equals<z.infer<typeof orderResponsibilitySummarySchema>, OrderResponsibilitySummary>>;

export const orderQueueRowSchema = z.object({
  id: text,
  orderNumber: text,
  status: orderStatus,
  contactName: text,
  contactPhone: optional,
  deliveryMethod: orderDeliveryMethod,
  sortAt: text,
  rxPending: z.boolean().optional(),
  approvalRequired: z.boolean().optional(),
  canDecide: z.boolean().optional(),
  waitingSince: optional.optional(),
  partnerReturnBadge: z.enum(['حوّل من شريك رفض', 'حوّل من شريك لم يرد']).nullish(),
  partnerWholesale: z.boolean().optional(),
  routedToPartner: z.boolean().optional(),
  responsibility: orderResponsibilitySummarySchema.nullish(),
  address: optional.optional(),
  notes: optional.optional(),
}) satisfies z.ZodType<OrderQueueRow>;
type _rowExact = Expect<Equals<z.infer<typeof orderQueueRowSchema>, OrderQueueRow>>;

export const orderQueueSchema = z.object({
  branchId: text,
  pageSize: z.int().positive(),
  rows: z.array(orderQueueRowSchema),
  counts: z.record(text, z.int().nonnegative()),
  total: z.int().nonnegative(),
  review: z.boolean(),
  approve: z.boolean().optional(),
  dispatch: z.boolean(),
  partnerRoutingEnabled: z.boolean().optional(),
}) satisfies z.ZodType<OrderQueueResponse>;
type _queueExact = Expect<Equals<z.infer<typeof orderQueueSchema>, OrderQueueResponse>>;

export const orderDetailLineSchema = z.object({
  id: text,
  name: text,
  sku: text,
  unit: text,
  enteredQuantityNumerator: digits,
  enteredQuantityDenominator: digits,
  quotedUnitPriceMinor: digits.nullable(),
  currencyCode: text,
  requiresPrescription: z.boolean(),
}) satisfies z.ZodType<OrderDetailLine>;
type _lineExact = Expect<Equals<z.infer<typeof orderDetailLineSchema>, OrderDetailLine>>;

export const orderEventSchema = z.object({
  eventType: text,
  toStatus: optional,
  reason: optional,
  occurredAt: text,
  actorName: optional.optional(),
  actorRoleLabel: optional.optional(),
}) satisfies z.ZodType<OrderEvent>;
type _eventExact = Expect<Equals<z.infer<typeof orderEventSchema>, OrderEvent>>;

export const orderStockHoldSchema = z.object({
  status: orderHoldStatus,
  expiresAt: text,
}) satisfies z.ZodType<OrderStockHold>;
type _stockHoldExact = Expect<Equals<z.infer<typeof orderStockHoldSchema>, OrderStockHold>>;

export const orderFulfillmentSchema = z.object({
  id: text,
  status: text,
  deliveryMethod: orderDeliveryMethod,
  courierUserId: optional,
  courierName: optional,
}) satisfies z.ZodType<OrderFulfillment>;
type _fulfillmentExact = Expect<Equals<z.infer<typeof orderFulfillmentSchema>, OrderFulfillment>>;

export const orderSaleLinkSchema = z.object({
  id: text,
  saleNumber: text,
  saleStatus: text,
  invoiceId: optional,
  invoiceStatus: optional,
  settlementStatus: optional,
}) satisfies z.ZodType<OrderSaleLink>;
type _saleLinkExact = Expect<Equals<z.infer<typeof orderSaleLinkSchema>, OrderSaleLink>>;

export const orderPartnerRoutingSchema = z.object({
  status: z.enum(['pending', 'accepted', 'rejected', 'expired']),
  expiresAt: text,
  decidedAt: optional.optional(),
  decisionReason: optional.optional(),
}) satisfies z.ZodType<OrderPartnerRouting>;
type _partnerRoutingExact = Expect<Equals<z.infer<typeof orderPartnerRoutingSchema>, OrderPartnerRouting>>;

export const orderDetailSchema = z.object({
  id: text,
  order_number: text,
  status: orderStatus,
  branch_id: text,
  contact_name: text,
  contact_phone: optional,
  delivery_method: orderDeliveryMethod,
  submitted_at: text,
  delivery_address: optional,
  delivery_notes: optional,
  scale: z.int().min(0).max(6),
  handoverReady: z.boolean(),
  hold: orderStockHoldSchema.nullable(),
  sale: orderSaleLinkSchema.nullable(),
  lines: z.array(orderDetailLineSchema),
  events: z.array(orderEventSchema),
  fulfillment: orderFulfillmentSchema.nullable(),
  approval_required: z.int().min(0).max(1).optional(),
  approvalRequired: z.boolean().optional(),
  canDecide: z.boolean().optional(),
  partnerReturnBadge: z.enum(['حوّل من شريك رفض', 'حوّل من شريك لم يرد']).nullish(),
  partnerRouting: orderPartnerRoutingSchema.nullish(),
  responsibility: orderResponsibilitySummarySchema.nullish(),
}) satisfies z.ZodType<OrderDetail>;
type _detailExact = Expect<Equals<z.infer<typeof orderDetailSchema>, OrderDetail>>;

export const courierSchema = z.object({
  id: text,
  displayName: text,
  phone: optional,
}) satisfies z.ZodType<Courier>;
type _courierExact = Expect<Equals<z.infer<typeof courierSchema>, Courier>>;

export const courierRosterSchema = z.object({
  branchId: text,
  couriers: z.array(courierSchema),
}) satisfies z.ZodType<CourierRoster>;
type _rosterExact = Expect<Equals<z.infer<typeof courierRosterSchema>, CourierRoster>>;
