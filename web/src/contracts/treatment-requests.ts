/**
 * Zod schemas for treatment request stages, bound to the shared server
 * contracts so any drift breaks `tsc` immediately. Corrupt stage payloads
 * (a conversion without an order id, a rejection without a reason) are
 * rejected at runtime.
 */
import { z } from 'zod';
import {
  TREATMENT_AGE_GROUPS,
  TREATMENT_REQUEST_STATUSES,
  TREATMENT_REQUEST_TYPES,
  type TreatmentAgeGroup,
  type TreatmentQuoteItem,
  type TreatmentRequestStage,
  type TreatmentRequestStatus,
  type TreatmentRequestType,
} from '../../../server/contracts/treatment-requests.js';
import { Expect, Equals, minorUnits } from './shared';

export const treatmentRequestStatus = z.enum(TREATMENT_REQUEST_STATUSES);
type _status = Expect<Equals<z.infer<typeof treatmentRequestStatus>, TreatmentRequestStatus>>;

export const treatmentRequestType = z.enum(TREATMENT_REQUEST_TYPES);
type _type = Expect<Equals<z.infer<typeof treatmentRequestType>, TreatmentRequestType>>;

export const treatmentAgeGroup = z.enum(TREATMENT_AGE_GROUPS);
type _ageGroup = Expect<Equals<z.infer<typeof treatmentAgeGroup>, TreatmentAgeGroup>>;

export const treatmentQuoteItemSchema = z.object({
  id: z.string(),
  lineNo: z.int(),
  scale: z.int(),
  productId: z.string(),
  productUnitId: z.string(),
  quantityNumerator: minorUnits,
  quantityDenominator: minorUnits,
  unitPriceMinor: minorUnits,
  lineTotalMinor: minorUnits,
  name: z.string(),
  sku: z.string(),
  requiresPrescription: z.boolean(),
  isAlternative: z.boolean(),
  dosageNote: z.string().nullable(),
}) satisfies z.ZodType<TreatmentQuoteItem>;
type _quoteItemExact = Expect<Equals<z.infer<typeof treatmentQuoteItemSchema>, TreatmentQuoteItem>>;

const ref = {
  id: z.string(),
  branchId: z.string(),
  customerId: z.string(),
  requestType: treatmentRequestType,
};

/** Each status validates exactly the data that status requires. */
export const treatmentStageSchema = z.discriminatedUnion('status', [
  z.object({ ...ref, status: z.literal('submitted'), createdAt: z.string() }),
  z.object({
    ...ref,
    status: z.literal('under_review'),
    createdAt: z.string(),
    reviewedBy: z.string().nullable(),
  }),
  z.object({
    ...ref,
    status: z.literal('needs_info'),
    createdAt: z.string(),
    reviewedBy: z.string(),
  }),
  z.object({
    ...ref,
    status: z.literal('quoted'),
    createdAt: z.string(),
    quotedAt: z.string(),
    quotedBy: z.string(),
    quotedTotalMinor: minorUnits,
    currencyCode: z.string(),
    quoteVersion: z.int(),
  }),
  z.object({
    ...ref,
    status: z.literal('approved'),
    createdAt: z.string(),
    quotedTotalMinor: minorUnits,
    currencyCode: z.string(),
    quoteVersion: z.int(),
    approvedAt: z.string(),
  }),
  z.object({
    ...ref,
    status: z.literal('converted_to_order'),
    createdAt: z.string(),
    quotedTotalMinor: minorUnits,
    currencyCode: z.string(),
    quoteVersion: z.int(),
    orderId: z.string(),
    convertedAt: z.string(),
  }),
  z.object({
    ...ref,
    status: z.literal('rejected'),
    createdAt: z.string(),
    rejectionReason: z.string(),
  }),
  z.object({
    ...ref,
    status: z.literal('cancelled'),
    createdAt: z.string(),
    cancelledAt: z.string(),
  }),
]) satisfies z.ZodType<TreatmentRequestStage>;
type _stageExact = Expect<Equals<z.infer<typeof treatmentStageSchema>, TreatmentRequestStage>>;
