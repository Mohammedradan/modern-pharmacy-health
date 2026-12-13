import type { CatalogProductsResponse } from './catalog.js';
import type { CreateSaleBody, CreateSaleResponse, SaleLineInput, SalesResponse } from './sales.js';

const product = {
  id: 'product', sku: 'P1', name: 'صنف تجريبي', genericName: null, categoryId: null,
  baseUnitId: 'unit', trackingPolicy: 'not_tracked', isSplittable: true,
  requiresPrescription: false, isActive: true,
  createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z'
} satisfies CatalogProductsResponse['products'][number];
const catalog: CatalogProductsResponse = { branchId: null, products: [product] };
const line = { productId: product.id, productUnitId: 'pack', quantityNumerator: 1 };
const request: CreateSaleBody = {
  currencyCode: 'YER', expectedBranchId: 'branch', lines: [{ ...line, quantityDenominator: 2 }]
};
const draft: CreateSaleResponse = { sale: {
  id: 'sale', saleNumber: 'S1', status: 'draft', currencyCode: 'YER', totalMinor: '1250',
  lines: [{ id: 'line', productId: product.id, baseQuantity: '5', unitPriceMinor: '2500', lineTotalMinor: '1250' }]
} };
const history: SalesResponse = {
  branchId: 'branch', branchName: 'فرع', canCreate: true, hasMore: false,
  sales: [{ id: 'sale', saleNumber: 'S1', status: 'posted', currencyCode: 'YER', scale: 2,
    totalMinor: '9007199254740993', createdAt: product.createdAt, invoiceNumber: null }]
};

// @ts-expect-error List responses use booleans, not SQLite flags.
const badProduct: CatalogProductsResponse = { branchId: null, products: [{ ...product, isActive: 1 }] };
// @ts-expect-error A sale needs at least one line.
const empty: CreateSaleBody = { lines: [] };
// @ts-expect-error Quantities must identify the selected product unit.
const incomplete: SaleLineInput = { productId: product.id, quantityNumerator: 1 };
// @ts-expect-error The server resolves the price; the POS does not submit it.
const priced: SaleLineInput = { ...line, unitPriceMinor: '2500' };
// @ts-expect-error JSON cannot carry a BigInt quantity.
const invalidQuantity: SaleLineInput = { ...line, quantityNumerator: 1n };
// @ts-expect-error Minor amounts are integer strings, not decimal amounts.
draft.sale.totalMinor = '12.50';
// @ts-expect-error Numeric money may lose precision.
draft.sale.totalMinor = 1250;
// @ts-expect-error Creating a sale does not post it.
draft.sale.status = 'posted';
