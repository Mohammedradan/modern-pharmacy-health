/**
 * Zod schemas for the sales/pricing API payloads, bound to the shared server
 * contracts so any drift breaks `tsc` immediately. Amounts are integer
 * strings — they never round-trip through `Number`.
 */
import { z } from 'zod';
import type {
  CreateSaleBody,
  CreateSaleResponse,
  DraftSaleLine,
  MinorUnits,
  SaleLineInput,
  SaleSummary,
  SalesResponse,
} from '../../../server/contracts/sales.js';
import { Expect, Equals, minorUnits } from './shared';

const id = z.string();

export const saleLineInputSchema = z.object({
  productId: id,
  productUnitId: id,
  quantityNumerator: z.number(),
  quantityDenominator: z.number().optional(),
}) satisfies z.ZodType<SaleLineInput>;
type _lineInputExact = Expect<Equals<z.infer<typeof saleLineInputSchema>, SaleLineInput>>;

/** A draft sale needs at least one line: the tuple rejects an empty list. */
export const createSaleBodySchema = z.object({
  expectedBranchId: id.optional(),
  currencyCode: id.optional(),
  customerId: id.nullable().optional(),
  lines: z.tuple([saleLineInputSchema]).rest(saleLineInputSchema),
}) satisfies z.ZodType<CreateSaleBody>;
type _createBodyExact = Expect<Equals<z.infer<typeof createSaleBodySchema>, CreateSaleBody>>;

export const draftSaleLineSchema = z.object({
  id: id,
  productId: id,
  baseQuantity: minorUnits,
  unitPriceMinor: minorUnits,
  lineTotalMinor: minorUnits,
}) satisfies z.ZodType<DraftSaleLine>;
type _draftLineExact = Expect<Equals<z.infer<typeof draftSaleLineSchema>, DraftSaleLine>>;

export const createSaleResponseSchema = z.object({
  sale: z.object({
    id: id,
    saleNumber: id,
    status: z.literal('draft'),
    currencyCode: id,
    totalMinor: minorUnits,
    lines: z.array(draftSaleLineSchema),
  }),
}) satisfies z.ZodType<CreateSaleResponse>;
type _createResponseExact = Expect<Equals<z.infer<typeof createSaleResponseSchema>, CreateSaleResponse>>;

export const saleSummarySchema = z.object({
  id: id,
  saleNumber: id,
  status: z.enum(['draft', 'posted', 'cancelled']),
  createdAt: id,
  invoiceNumber: id.nullable(),
  currencyCode: id,
  scale: z.number(),
  totalMinor: minorUnits,
}) satisfies z.ZodType<SaleSummary>;
type _summaryExact = Expect<Equals<z.infer<typeof saleSummarySchema>, SaleSummary>>;

export const salesResponseSchema = z.object({
  branchId: id,
  branchName: id,
  canCreate: z.boolean(),
  sales: z.array(saleSummarySchema),
  hasMore: z.boolean(),
}) satisfies z.ZodType<SalesResponse>;
type _historyExact = Expect<Equals<z.infer<typeof salesResponseSchema>, SalesResponse>>;

export type { MinorUnits };
