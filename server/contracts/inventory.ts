/**
 * Inventory contracts for the versioned platform API.
 *
 * Field names and response shapes mirror the live endpoints exactly
 * (`GET /api/v1/inventory/overview`, `GET /api/v1/inventory/movements`)
 * as parsed by `web/src/inventory/model.ts`. Quantities on the wire are
 * digit strings, never JS numbers. Pure types plus dependency-free
 * vocabularies.
 */

export const BATCH_STATUSES = ['active', 'blocked', 'quarantine', 'expired'] as const;

export type BatchStatus = (typeof BATCH_STATUSES)[number];

export const STORAGE_LOCATION_TYPES = ['saleable', 'quarantine'] as const;

export type StorageLocationType = (typeof STORAGE_LOCATION_TYPES)[number];

export const STOCK_MOVEMENT_TYPES = [
  'receipt',
  'transfer',
  'adjustment_gain',
  'adjustment_loss',
  'issue',
  'return_in',
  'return_out',
  'reversal',
] as const;

export type StockMovementType = (typeof STOCK_MOVEMENT_TYPES)[number];

/** Shared stock fields of a product batch at a glance. */
export interface StockLevel {
  product_id: string;
  sku: string;
  product_name: string;
  batch_number: string | null;
  expiry_date: string | null;
  is_expired: boolean;
  on_hand_base: string;
  reserved_base: string;
  available_base: string;
}

/** One batch × storage-location balance. */
export interface StockBalance extends StockLevel {
  batch_id: string;
  location_id: string;
  location_name: string;
  location_code: string;
  batch_status: BatchStatus;
}

/** Batch master data shown next to the balances. */
export interface StockBatch extends StockLevel {
  id: string;
  status: BatchStatus;
  received_at: string;
  unit: string;
}

export interface StorageLocation {
  id: string;
  name: string;
  code: string;
  type: StorageLocationType;
}

export interface InventoryAlert {
  kind: 'lowStock' | 'nearExpiry';
  sku: string;
  name: string;
  unit: string;
  quantity: string;
  expiryDate: string | null;
  batchId: string | null;
}

export interface InventoryAlerts {
  lowStockBase: number;
  expiryDays: number;
  lowStock: number;
  nearExpiry: number;
  alerts: InventoryAlert[];
}

/** GET /api/v1/inventory/overview */
export interface InventoryOverview {
  branchId: string;
  asOf: string;
  balances: StockBalance[];
  batches: StockBatch[];
  locations: StorageLocation[];
  alerts: InventoryAlerts;
}

export interface StockMovementRow {
  id: string;
  movementId: string;
  type: StockMovementType;
  postedAt: string;
  reason: string | null;
  name: string;
  sku: string;
  batchNumber: string | null;
  unit: string;
  origin: string | null;
  destination: string | null;
  quantity: string;
}

/** GET /api/v1/inventory/movements */
export interface StockMovementHistory {
  branchId: string;
  hasMore: boolean;
  rows: StockMovementRow[];
}
