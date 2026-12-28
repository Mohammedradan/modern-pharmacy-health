/** Tiny path helpers for the account menu. Keep this module free of guide copy
 *  so the staff shell never downloads `content.ts` until `/app/guide` loads. */
export const GUIDE_PATH = '/app/guide';

export const GUIDE_SECTION_BY_PATH: Record<string, string> = {
  '/app/dashboard': 'start',
  '/app/guide': 'start',
  '/app/pos': 'pos',
  '/app/orders': 'orders',
  '/app/review': 'review',
  '/app/courier': 'courier',
  '/app/inventory': 'inventory',
  '/app/catalog': 'catalog',
  '/app/purchasing': 'purchasing',
  '/app/receiving': 'receiving',
  '/app/suppliers': 'suppliers',
  '/app/customers': 'customers',
  '/app/support': 'support',
  '/app/categories': 'categories',
  '/app/entities': 'entities',
  '/app/publishing': 'publishing',
  '/app/accounting': 'accounting',
  '/app/reports': 'reports',
  '/app/staff': 'staff',
  '/app/branches': 'branches',
  '/app/audit': 'audit',
  '/app/settings': 'settings',
};

export function isGuidePath(pathname: string): boolean {
  return pathname === GUIDE_PATH;
}

export function sectionIdForPath(pathname: string): string {
  return GUIDE_SECTION_BY_PATH[pathname] ?? 'start';
}

export function guideHrefForPath(pathname: string): string {
  const id = sectionIdForPath(pathname);
  return id === 'start' ? GUIDE_PATH : `${GUIDE_PATH}#${id}`;
}

/** Contextual help target, or null when the guide is already on screen. */
export function contextualGuideHref(pathname: string): string | null {
  if (isGuidePath(pathname)) return null;
  return guideHrefForPath(pathname);
}
