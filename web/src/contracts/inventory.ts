/**
 * Zod schemas for the inventory API responses, bound to the shared server
 * contracts so any drift breaks `tsc` immediately. Runtime validation matches
 * `web/src/inventory/model.ts` field for field.
 */
import { z } from 'zod';
import {
  BATCH_STATUSES,
  STORAGE_LOCATION_TYPES,
  STOCK_MOVEMENT_TYPES,
  type BatchStatus,
  type InventoryAlert,
  type InventoryAlerts,
  type InventoryOverview,
  type StockBalance,
  type StockBatch,
  type StockLevel,
  type StockMovementHistory,
  type StockMovementRow,
  type StockMovementType,
  type StorageLocation,
  type StorageLocationType,
} from '../../../server/contracts/inventory.js';
import { Expect, Equals, digits } from './shared';

export const batchStatus = z.enum(BATCH_STATUSES);
type _batchStatus = Expect<Equals<z.infer<typeof batchStatus>, BatchStatus>>;

export const storageLocationType = z.enum(STORAGE_LOCATION_TYPES);
type _locationType = Expect<Equals<z.infer<typeof storageLocationType>, StorageLocationType>>;

export const stockMovementType = z.enum(STOCK_MOVEMENT_TYPES);
type _movementType = Expect<Equals<z.infer<typeof stockMovementType>, StockMovementType>>;

const text = z.string();
const optional = text.nullable();

export const stockLevelSchema = z.object({
  product_id: text,
  sku: text,
  product_name: text,
  batch_number: optional,
  expiry_date: optional,
  is_expired: z.boolean(),
  on_hand_base: digits,
  reserved_base: digits,
  available_base: digits,
}) satisfies z.ZodType<StockLevel>;
type _levelExact = Expect<Equals<z.infer<typeof stockLevelSchema>, StockLevel>>;

export const stockBalanceSchema = stockLevelSchema.extend({
  batch_id: text,
  location_id: text,
  location_name: text,
  location_code: text,
  batch_status: batchStatus,
}) satisfies z.ZodType<StockBalance>;
type _balanceExact = Expect<Equals<z.infer<typeof stockBalanceSchema>, StockBalance>>;

export const stockBatchSchema = stockLevelSchema.extend({
  id: text,
  status: batchStatus,
  received_at: text,
  unit: text,
}) satisfies z.ZodType<StockBatch>;
type _batchExact = Expect<Equals<z.infer<typeof stockBatchSchema>, StockBatch>>;

export const storageLocationSchema = z.object({
  id: text,
  name: text,
  code: text,
  type: storageLocationType,
}) satisfies z.ZodType<StorageLocation>;
type _locationExact = Expect<Equals<z.infer<typeof storageLocationSchema>, StorageLocation>>;

export const inventoryAlertSchema = z.object({
  kind: z.enum(['lowStock', 'nearExpiry']),
  sku: text,
  name: text,
  unit: text,
  quantity: digits,
  expiryDate: optional,
  batchId: optional,
}) satisfies z.ZodType<InventoryAlert>;
type _alertExact = Expect<Equals<z.infer<typeof inventoryAlertSchema>, InventoryAlert>>;

export const inventoryAlertsSchema = z.object({
  lowStockBase: z.int(),
  expiryDays: z.int(),
  lowStock: z.int(),
  nearExpiry: z.int(),
  alerts: z.array(inventoryAlertSchema),
}) satisfies z.ZodType<InventoryAlerts>;
type _alertsExact = Expect<Equals<z.infer<typeof inventoryAlertsSchema>, InventoryAlerts>>;

export const inventoryOverviewSchema = z.object({
  branchId: text,
  asOf: text,
  balances: z.array(stockBalanceSchema),
  batches: z.array(stockBatchSchema),
  locations: z.array(storageLocationSchema),
  alerts: inventoryAlertsSchema,
}) satisfies z.ZodType<InventoryOverview>;
type _overviewExact = Expect<Equals<z.infer<typeof inventoryOverviewSchema>, InventoryOverview>>;

export const stockMovementRowSchema = z.object({
  id: text,
  movementId: text,
  type: stockMovementType,
  postedAt: text,
  reason: optional,
  name: text,
  sku: text,
  batchNumber: optional,
  unit: text,
  origin: optional,
  destination: optional,
  quantity: digits,
}) satisfies z.ZodType<StockMovementRow>;
type _rowExact = Expect<Equals<z.infer<typeof stockMovementRowSchema>, StockMovementRow>>;

export const stockMovementHistorySchema = z.object({
  branchId: text,
  hasMore: z.boolean(),
  rows: z.array(stockMovementRowSchema),
}) satisfies z.ZodType<StockMovementHistory>;
type _historyExact = Expect<Equals<z.infer<typeof stockMovementHistorySchema>, StockMovementHistory>>;
