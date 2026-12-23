// JSON integers serialized as strings: never round-trip through Number.
export type MinorUnits = `${bigint}`;

// GET /api/v1/sales includes the scale; creating a draft does not.
export interface SaleAmount {
  currencyCode: string;
  scale: number;
  totalMinor: MinorUnits;
}

export interface SaleSummary extends SaleAmount {
  id: string;
  saleNumber: string;
  status: 'draft' | 'posted' | 'cancelled';
  createdAt: string;
  invoiceNumber: string | null;
}

export interface SalesResponse {
  branchId: string;
  branchName: string;
  canCreate: boolean;
  sales: SaleSummary[];
  hasMore: boolean;
}

// POS sends positive safe integers. The server validates range and conversion.
// Optionals carry `| undefined` so the Zod schemas in web/src/contracts/ bind
// them exactly under `exactOptionalPropertyTypes`.
export interface SaleLineInput {
  productId: string;
  productUnitId: string;
  quantityNumerator: number;
  quantityDenominator?: number | undefined;
}

// POST /api/v1/sales — Idempotency-Key is a header, not a body field.
export interface CreateSaleBody {
  expectedBranchId?: string | undefined;
  currencyCode?: string | undefined;
  customerId?: string | null | undefined;
  lines: [SaleLineInput, ...SaleLineInput[]];
}

export interface DraftSaleLine {
  id: string;
  productId: string;
  baseQuantity: `${bigint}`;
  unitPriceMinor: MinorUnits;
  lineTotalMinor: MinorUnits;
}

export interface CreateSaleResponse {
  sale: {
    id: string;
    saleNumber: string;
    status: 'draft';
    currencyCode: string;
    totalMinor: MinorUnits;
    lines: DraftSaleLine[];
  };
}

// GET /api/v1/sales/availability?productIds=a,b — requires sales.sale.create.
// Batches are listed in issue order; quantities use the product's base unit.
export interface SaleAvailabilityResponse {
  branchId: string;
  today: string;
  expiryAlertDays: number;
  lowStockThreshold: number;
  products: {
    productId: string;
    unitName: string;
    availableBase: `${bigint}`;
    batches: { batchNumber: string | null; expiryDate: string | null; availableBase: `${bigint}` }[];
  }[];
}
