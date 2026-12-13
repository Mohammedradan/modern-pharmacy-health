// GET /api/v1/catalog/products — listCatalogProducts, not the detail endpoint.
export interface CatalogProduct {
  id: string;
  sku: string;
  name: string;
  genericName: string | null;
  categoryId: string | null;
  baseUnitId: string;
  trackingPolicy: 'batch_expiry_required' | 'batch_required_only' | 'not_tracked';
  isSplittable: boolean;
  requiresPrescription: boolean;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CatalogProductsResponse {
  branchId: string | null;
  products: CatalogProduct[];
}
